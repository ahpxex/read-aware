import { ContentBudgetError } from "./content-budget.js";
import type { Book, BookMetadata, BookSection, MediaMetadata, Rendition, TOCFragment, TOCItem } from "./book.js";
import { NS, MIME, isExternal, resolveURL } from "./epub-dom.js";
import { getMetadata } from "./epub-metadata.js";
import { getDisplayOptions, getHTMLFragment, getPageSpread, parseNav, parseNCX } from "./epub-navigation.js";
import { Encryption, Resources } from "./epub-resources.js";
import type { Archive, ManifestItem, SHA1 } from "./epub-resources.js";
import { parseContentDocument, picturePage } from "./epub-document.js";
import { parseXML } from "./xml-document.js";
import { Loader } from "./epub-loader.js";
import { entryFinder } from "./entry-names.js";
import { BookParseError, isParseFailure } from "./errors.js";
import { decodeAddress, decodeName } from "./escapes.js";
import { MediaOverlay } from "./media-overlay.js";

export class EPUB implements Book {
  readonly loadText: Archive["loadText"];
  readonly loadBlob: Archive["loadBlob"];
  readonly getSize: Archive["getSize"];
  readonly #resourceURL: Archive["resourceURL"];
  sections: BookSection[] = [];
  metadata: BookMetadata = {};
  rendition: Rendition = {};
  media: MediaMetadata = {};
  toc: TOCItem[] | null = null;
  pageList: TOCItem[] | null = null;
  landmarks: TOCItem[] | null = null;
  dir: string | null = null;
  transformTarget: EventTarget | undefined;
  /** The package documents in the archive, as it lists them. */
  readonly #packages: readonly string[];
  #resources: Resources | undefined;
  #loader: Loader | undefined;
  #encryption: Encryption;
  #overlays = new Set<MediaOverlay>();
  readonly #picturePages = new Map<string, ManifestItem>();
  /** READAWARE: section index by its id, so resolving a TOC of tens of thousands of hrefs stays linear. */
  #sectionIndexById: { sections: BookSection[]; byId: Map<string, number> } | null = null;
  #closed = false;

  constructor({ entries, loadText, loadBlob, getSize, resourceURL, sha1 }: Archive & { sha1?: SHA1 }) {
    this.#packages = (entries ?? [])
      .map(({ filename }) => filename)
      .filter((name) => name.toLowerCase().endsWith(".opf"));
    const find = entries && entryFinder(entries.map(({ filename }) => filename));
    const entry = (name: string) => find?.(name) ?? name;
    this.loadText = (name) => loadText(entry(name));
    this.loadBlob = (name) => loadBlob(entry(name));
    this.getSize = (name) => getSize(entry(name));
    this.#resourceURL = resourceURL && ((name) => resourceURL(entry(name)));
    this.#encryption = new Encryption(sha1);
  }
  get resources(): Resources {
    if (!this.#resources) throw new Error("EPUB has not been initialized");
    return this.#resources;
  }
  async #loadXML(uri: string): Promise<Document | null> {
    const text = await this.loadText(uri);
    return text == null ? null : parseXML(text, uri);
  }
  async init(): Promise<this> {
    try {
      return await this.#init();
    } catch (error) {
      this.destroy();
      throw error;
    }
  }
  /** The package document: the one the container names, or else the first there is (`package_document` in `crates/store`). */
  async #loadPackage(): Promise<{ opf: Document; opfPath: string }> {
    const container = await this.#loadXML("META-INF/container.xml").catch((error: unknown) => {
      if (!isParseFailure(error)) throw error;
      // The package is looked for by its name instead.
      return null;
    });
    // By local name: a container that forgot its namespace still names the package.
    const rootfiles = Array.from(container?.getElementsByTagNameNS("*", "rootfile") ?? []);
    const typed = rootfiles.filter((el) => el.getAttribute("media-type") === "application/oebps-package+xml");
    const named = [...typed, ...rootfiles].map((rootfile) => rootfile.getAttribute("full-path"));
    for (const opfPath of new Set([...named, ...this.#packages])) {
      const opf = opfPath ? await this.#loadXML(opfPath) : null;
      if (opfPath && opf) return { opf, opfPath };
    }
    throw new BookParseError("The book has no package document");
  }
  async #init(): Promise<this> {
    if (this.#closed) throw new Error("EPUB was closed");
    const { opf, opfPath } = await this.#loadPackage();
    await this.#encryption.init(await this.#loadXML("META-INF/encryption.xml"), opf);
    if (this.#closed) throw new Error("EPUB was closed");
    this.#resources = new Resources(opf, (href) => resolveURL(href, opfPath));
    const loader = new Loader(
      {
        loadText: (href) => {
          const picture = this.#picturePages.get(href);
          return picture ? this.#picturePage(picture) : this.loadText(href);
        },
        loadBlob: async (href) => {
          const blob = await this.loadBlob(href);
          return blob ? this.#encryption.decode(href, blob) : null;
        },
      },
      this.resources,
      // READAWARE: images and fonts, which are most of what a page refers
      // to. An obfuscated entry is decoded here, so it cannot be served as
      // it is; audio and video keep their Blob, which the webview can seek.
      ({ href, mediaType }) =>
        this.#encryption.encodes(href) || /^(audio|video)\//i.test(mediaType)
          ? null
          : (this.#resourceURL?.(href) ?? null),
    );
    this.#loader = loader;
    this.transformTarget = loader.eventTarget;
    // Some converters mark every file as not of the reading order. Then the
    // mark says nothing, and the files are read in the order they stand in.
    const ordered = this.resources.spine.some(({ linear }) => linear !== "no");
    this.sections = this.resources.spine.map(({ item, linear, properties, cfi }) => ({
      id: item.href,
      linear: ordered ? linear : null,
      cfi,
      size: this.getSize(item.href) ?? 0,
      pageSpread: getPageSpread(properties),
      load: async () => {
        const url = await loader.loadItem(this.#pageOf(item));
        if (!url) throw new BookParseError(`EPUB section is not in the archive: ${item.href}`);
        return url;
      },
      unload: () => loader.unloadItem(this.#pageOf(item)),
      createDocument: () => this.loadDocument(item),
      getImageStyles: async (doc, signal) => {
        const sheets: { text: string; resolveHref: (href: string) => string }[] = [];
        const visited = new Set<string>();
        let chars = 0;
        const imports = (text: string) =>
          Array.from(text.matchAll(/@import\s+(?:url\(\s*)?["']([^"'\n]+)["']/gi), (match) => match[1]);
        const load = async (src: string, base: string): Promise<void> => {
          signal?.throwIfAborted();
          const href = resolveURL(src, base).split("#")[0];
          if (isExternal(href) || href.startsWith("//") || visited.has(href)) return;
          const item = this.resources.getItemByHref(href);
          if (item?.mediaType !== "text/css") return;
          visited.add(href);
          if (visited.size > 32 || (this.getSize(href) ?? 0) > 512 * 1024) throw new ContentBudgetError();
          const text = await this.loadText(href);
          signal?.throwIfAborted();
          if (text == null) throw new Error("Book image stylesheet is missing");
          if ((chars += text.length) > 512 * 1024) throw new ContentBudgetError();
          sheets.push({
            text,
            resolveHref: (source) => {
              const target = resolveURL(source, href);
              return isExternal(target) || target.startsWith("//") ? target : "/" + target;
            },
          });
          for (const source of imports(text)) await load(source, href);
        };
        for (const link of doc.querySelectorAll('link[rel~="stylesheet"][href]'))
          await load(link.getAttribute("href")!, item.href);
        for (const style of doc.querySelectorAll("style"))
          for (const href of imports(style.textContent ?? "")) await load(href, item.href);
        return sheets;
      },
      loadImage: async (element) => {
        const src =
          element.getAttribute("src") ?? element.getAttribute("href") ?? element.getAttributeNS(NS.XLINK, "href");
        if (!src) return null;
        const href = resolveURL(src, item.href).split("#")[0];
        if (isExternal(href)) return null;
        const resource = this.resources.getItemByHref(href);
        if (!resource?.mediaType.startsWith("image/")) return null;
        if ((this.getSize(href) ?? 0) > 16 * 1024 * 1024) throw new Error("Image exceeds resource limit");
        const blob = await this.loadBlob(href);
        return blob ? new Blob([await this.#encryption.decode(href, blob)], { type: resource.mediaType }) : null;
      },
      resolveHref: (href) => resolveURL(href, item.href),
      mediaOverlay: this.resources.getItemByID(item.mediaOverlay),
    }));
    if (!this.sections.length) throw new Error("EPUB has no readable sections");
    const { navPath, ncxPath } = this.resources;
    if (navPath)
      try {
        const doc = await this.#loadXML(navPath);
        if (!doc) throw new Error("Missing EPUB navigation document");
        const nav = parseNav(doc, (href) => resolveURL(href, navPath));
        this.toc = nav.toc;
        this.pageList = nav.pageList;
        this.landmarks = nav.landmarks;
      } catch (error) {
        console.warn("Could not read EPUB navigation", error);
      }
    if (!this.toc && ncxPath)
      try {
        const doc = await this.#loadXML(ncxPath);
        if (!doc) throw new Error("Missing EPUB NCX document");
        const ncx = parseNCX(doc, (href) => resolveURL(href, ncxPath));
        this.toc = ncx.toc;
        this.pageList ??= ncx.pageList;
      } catch (error) {
        console.warn("Could not read EPUB NCX navigation", error);
      }
    this.landmarks ??= this.resources.guide ?? null;
    const { metadata, rendition, media } = getMetadata(opf);
    this.metadata = metadata;
    this.rendition = rendition;
    this.media = media;
    this.dir = this.resources.pageProgressionDirection;
    const display = await this.#displayOptions();
    if (display?.fixedLayout === "true") this.rendition.layout ??= "pre-paginated";
    const firstLinear = this.sections.find((section) => section.linear !== "no");
    if (display?.openToSpread === "false" && firstLinear)
      firstLinear.pageSpread ??= this.dir === "rtl" ? "left" : "right";
    if (this.#closed) throw new Error("EPUB was closed");
    return this;
  }
  /** What another reading system was told about the layout; a book is read without it. */
  async #displayOptions() {
    try {
      return getDisplayOptions(
        (await this.#loadXML("META-INF/com.apple.ibooks.display-options.xml")) ??
          (await this.#loadXML("META-INF/com.kobobooks.display-options.xml")),
      );
    } catch (error) {
      console.warn("Could not read EPUB display options", error);
      return undefined;
    }
  }
  /**
   * READAWARE: the page to lay out for an item of the reading order. A
   * picture by itself is no document the columns can be built in, so it gets
   * a page around it; a fixed-layout page is shown as it is.
   */
  #pageOf(item: ManifestItem): ManifestItem {
    if (!item.mediaType.startsWith("image/") || this.rendition.layout === "pre-paginated") return item;
    const href = `${item.href}#page`;
    this.#picturePages.set(href, item);
    return { ...item, href, mediaType: MIME.XHTML };
  }
  async #picturePage(item: ManifestItem): Promise<string | null> {
    if (item.mediaType !== MIME.SVG) return picturePage(item.href);
    const svg = await this.loadText(item.href);
    return svg == null ? null : picturePage(item.href, svg);
  }
  async loadDocument(item: ManifestItem): Promise<Document> {
    const page = this.#pageOf(item);
    const text = await (page === item ? this.loadText(item.href) : this.#picturePage(item));
    if (text == null) throw new BookParseError(`EPUB document is not in the archive: ${item.href}`);
    return parseContentDocument(text, page.mediaType, item.href).doc;
  }
  getMediaOverlay(): MediaOverlay {
    const overlay = new MediaOverlay(this, (href) => this.#loadXML(href));
    this.#overlays.add(overlay);
    return overlay;
  }
  resolveCFI(cfi: string) {
    return this.resources.resolveCFI(cfi);
  }
  /** The section a path names: as it is written, or with its escapes decoded. */
  #sectionIndex(path: string): number {
    if (this.#sectionIndexById?.sections !== this.sections) {
      const byId = new Map<string, number>();
      // The first section wins, as a linear search would find it.
      for (const [index, section] of this.sections.entries())
        if (!byId.has(String(section.id))) byId.set(String(section.id), index);
      this.#sectionIndexById = { sections: this.sections, byId };
    }
    const { byId } = this.#sectionIndexById;
    return byId.get(path) ?? byId.get(decodeAddress(path)) ?? -1;
  }
  resolveHref(href: string) {
    const [path, hash] = href.split("#");
    const index = this.#sectionIndex(path);
    if (index < 0) return null;
    return { index, anchor: (doc: Document) => (hash ? getHTMLFragment(doc, decodeName(hash)) : 0) };
  }
  splitTOCHref(href: string): [string, string?] {
    const [path, hash] = href.split("#");
    const section = this.sections[this.#sectionIndex(path)];
    return [section ? String(section.id) : decodeAddress(path), hash ? decodeName(hash) : undefined];
  }
  getSectionHref(index: number) {
    const section = this.sections[index];
    return section ? String(section.id) : undefined;
  }
  getTOCFragment(doc: Document, id: TOCFragment | undefined) {
    return typeof id === "string" ? getHTMLFragment(doc, id) : doc.documentElement;
  }
  isExternal(uri: string) {
    return isExternal(uri);
  }
  async getCover(): Promise<Blob | null> {
    const cover = this.resources.cover ?? (await this.#imageOnCoverPage());
    if (!cover) return null;
    const blob = await this.loadBlob(cover.href);
    return blob ? new Blob([blob], { type: cover.mediaType }) : null;
  }
  /** READAWARE: the image a cover page shows, for a package that names only the page. */
  async #imageOnCoverPage(): Promise<ManifestItem | undefined> {
    const page = this.resources.coverPage;
    if (!page) return undefined;
    let doc: Document;
    try {
      doc = await this.loadDocument(page);
    } catch (error) {
      console.warn(`Could not read the EPUB cover page: ${page.href}`, error);
      return undefined;
    }
    const element = doc.querySelector("img[src], image");
    const src =
      element?.getAttribute("src") ?? element?.getAttributeNS(NS.XLINK, "href") ?? element?.getAttribute("href");
    if (!src) return undefined;
    const item = this.resources.getItemByHref(resolveURL(src, page.href).split("#")[0]);
    return item?.mediaType.startsWith("image/") ? item : undefined;
  }
  async getCalibreBookmarks(): Promise<unknown> {
    const text = await this.loadText("META-INF/calibre_bookmarks.txt");
    const magic = "encoding=json+base64:";
    if (text?.startsWith(magic)) return JSON.parse(atob(text.slice(magic.length)));
  }
  destroy() {
    this.#closed = true;
    for (const overlay of this.#overlays) overlay.stop();
    this.#overlays.clear();
    this.#loader?.destroy();
  }
}
