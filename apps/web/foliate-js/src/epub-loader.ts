import type { MaybePromise, ResourceTransformDetail } from "./book.js";
import type { Archive, ManifestItem, Resources } from "./epub-resources.js";
import { NS, MIME, isExternal, resolveURL } from "./epub-dom.js";
import { parseContentDocument } from "./epub-document.js";
import { BookParseError, isParseFailure } from "./errors.js";

export type ResourceLoadDetail = { type: string; isScript: boolean; allow: MaybePromise<boolean> };

// RegExp match records retain capture groups and offsets without the loosely
// typed variadic callback used by String.replace.
const replaceSeries = async (
  text: string,
  pattern: RegExp,
  replace: (match: RegExpExecArray) => MaybePromise<string>,
): Promise<string> => {
  const matches = pattern.global ? text.matchAll(pattern) : [pattern.exec(text)];
  let offset = 0,
    output = "";
  for (const match of matches) {
    if (!match) continue;
    output += text.slice(offset, match.index) + (await replace(match));
    offset = match.index + match[0].length;
  }
  return output + text.slice(offset);
};
const pathRelative = (from: string, to: string): string => {
  if (!from) return to;
  const a = from.replace(/\/$/, "").split("/"),
    b = to.replace(/\/$/, "").split("/");
  const index = (a.length > b.length ? a : b).findIndex((_, i) => a[i] !== b[i]);
  return index < 0 ? "" : [...Array<string>(a.length - index).fill(".."), ...b.slice(index)].join("/");
};
const pathDirname = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
const regexEscape = (text: string) => text.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
const isDocumentType = (type: string): type is "application/xhtml+xml" | "text/html" | "image/svg+xml" =>
  type === MIME.XHTML || type === MIME.HTML || type === MIME.SVG;

export class Loader {
  #cache = new Map<string, string>();
  #children = new Map<string, Set<string>>();
  #refCount = new Map<string, number>();
  #destroyed = false;
  readonly eventTarget = new EventTarget();
  constructor(
    private readonly archive: Pick<Archive, "loadText" | "loadBlob">,
    private readonly resources: Pick<Resources, "manifest" | "getItemByHref">,
    /**
     * READAWARE: a URL the page can load the resource from as it is, or null
     * when it must be unpacked here (see `Archive.resourceURL`). Asked only
     * for what a page merely displays: documents, scripts and stylesheets
     * are rewritten here, and reach the page as Blobs.
     */
    private readonly directURL: (item: ManifestItem) => string | null = () => null,
  ) {}

  async createURL(
    href: string,
    data: MaybePromise<string | Blob | null | undefined>,
    type: string,
    parent?: string,
  ): Promise<string | null> {
    const originalData = Promise.resolve(data).then((value) => {
      if (value == null) throw new BookParseError(`Missing EPUB resource: ${href}`);
      return value;
    });
    // A listener can replace the promise; otherwise the awaited data below
    // still propagates this rejection to the caller.
    void originalData.catch(() => {});
    const detail: ResourceTransformDetail = { name: href, type, data: originalData };
    Object.defineProperty(detail, "name", { writable: false });
    this.eventTarget.dispatchEvent(new CustomEvent<ResourceTransformDetail>("data", { detail }));
    let transformed: [string | Blob, string];
    try {
      transformed = await Promise.all([detail.data, detail.type]);
    } catch (error) {
      // A missing illustration or a damaged stylesheet must not hide the
      // rest of the chapter. Section loaders separately require their own
      // document URL.
      if (!isParseFailure(error)) throw error;
      console.warn(`EPUB resource is left out: ${href}`, error);
      return null;
    }
    const [newData, newType] = transformed;
    if (this.#destroyed) throw new Error("EPUB resources were closed");
    // Concurrent section loads share resources, including their ownership.
    const existing = this.#cache.get(href);
    if (existing) {
      this.#ref(href, parent);
      return existing;
    }
    const url = URL.createObjectURL(new Blob([newData], { type: newType }));
    this.#cache.set(href, url);
    this.#ref(href, parent);
    return url;
  }
  #ref(href: string, parent?: string) {
    if (parent) {
      const children = this.#children.get(parent) ?? new Set<string>();
      if (children.has(href)) return;
      children.add(href);
      this.#children.set(parent, children);
    }
    this.#refCount.set(href, (this.#refCount.get(href) ?? 0) + 1);
  }
  #unref(href: string) {
    const previous = this.#refCount.get(href);
    if (previous == null) return;
    if (previous > 1) {
      this.#refCount.set(href, previous - 1);
      return;
    }
    const url = this.#cache.get(href);
    if (url) URL.revokeObjectURL(url);
    this.#cache.delete(href);
    this.#refCount.delete(href);
    const children = this.#children.get(href);
    this.#children.delete(href);
    if (children) for (const child of children) this.#unref(child);
  }
  async loadItem(item?: ManifestItem, parents: string[] = []): Promise<string | null> {
    if (!item) return null;
    if (this.#destroyed) throw new Error("EPUB resources were closed");
    const { href, mediaType } = item;
    // Cyclic imports must not start an unbounded resource expansion.
    if (parents.includes(href)) return null;
    const isScript = MIME.JS.test(mediaType);
    const detail: ResourceLoadDetail = { type: mediaType, isScript, allow: true };
    this.eventTarget.dispatchEvent(new CustomEvent<ResourceLoadDetail>("load", { detail }));
    if (!(await detail.allow)) return null;
    const parent = parents.at(-1);
    const cached = this.#cache.get(href);
    if (cached) {
      this.#ref(href, parent);
      return cached;
    }
    if (isScript || isDocumentType(mediaType) || mediaType === MIME.CSS) return this.#loadReplaced(item, parents);
    // READAWARE: served where it is. Nothing is held here for it, so it has
    // no reference to count and unloading it is a no-op.
    const direct = this.directURL(item);
    if (direct) return direct;
    return this.createURL(
      href,
      Promise.resolve().then(() => this.archive.loadBlob(href)),
      mediaType,
      parent,
    );
  }
  async #loadHref(href: string, base: string, parents: string[]): Promise<string> {
    if (!href || href.startsWith("#") || isExternal(href)) return href;
    const path = resolveURL(href, base);
    const hashIndex = path.indexOf("#");
    const resource = hashIndex < 0 ? path : path.slice(0, hashIndex);
    const fragment = hashIndex < 0 ? "" : path.slice(hashIndex);
    const item = this.resources.getItemByHref(resource);
    if (!item) return href;
    const url = await this.loadItem(item, [...parents, base]);
    return url ? url + fragment : "";
  }
  async #loadReplaced(item: ManifestItem, parents: string[]): Promise<string | null> {
    const { href, mediaType } = item;
    const parent = parents.at(-1);
    let text: string | null | undefined;
    try {
      text = await this.archive.loadText(href);
    } catch (error) {
      // A data listener may replace a failed resource with its own data.
      return this.createURL(href, Promise.reject(error), mediaType, parent);
    }
    if (text == null) return this.createURL(href, text, mediaType, parent);
    if (isDocumentType(mediaType)) {
      const { doc, type } = parseContentDocument(text, mediaType, href);
      for (const node of Array.from(doc.childNodes)) {
        if (node.nodeType !== Node.PROCESSING_INSTRUCTION_NODE) continue;
        const data = node.nodeValue ?? "";
        const replaced = await replaceSeries(
          data,
          /(?:^|\s*)(href\s*=\s*['"])([^'"]*)(['"])/i,
          async ([, a, url, b]) => `${a}${await this.#loadHref(url, href, parents)}${b}`,
        );
        doc.replaceChild(doc.createProcessingInstruction(node.nodeName, replaced), node);
      }
      const replace = async (element: Element, attribute: string) => {
        const value = element.getAttribute(attribute);
        if (value != null) element.setAttribute(attribute, await this.#loadHref(value, href, parents));
      };
      for (const [selector, attribute] of [
        ["link[href]", "href"],
        ["[src]", "src"],
        ["[poster]", "poster"],
        ["object[data]", "data"],
      ] as const)
        for (const element of doc.querySelectorAll(selector)) await replace(element, attribute);
      for (const element of doc.querySelectorAll("[*|href]:not([href])")) {
        const value = element.getAttributeNS(NS.XLINK, "href");
        if (value != null) element.setAttributeNS(NS.XLINK, "xlink:href", await this.#loadHref(value, href, parents));
      }
      for (const element of doc.querySelectorAll("[srcset]"))
        element.setAttribute(
          "srcset",
          await replaceSeries(
            element.getAttribute("srcset") ?? "",
            /(\s*)(.+?)\s*((?:\s[\d.]+[wx])+\s*(?:,|$)|,\s+|$)/g,
            async ([, a, url, b]) => `${a}${await this.#loadHref(url, href, parents)}${b}`,
          ),
        );
      for (const element of doc.querySelectorAll("style"))
        if (element.textContent) element.textContent = await this.#replaceInlineCSS(element.textContent, href, parents);
      for (const element of doc.querySelectorAll("[style]"))
        element.setAttribute("style", await this.#replaceInlineCSS(element.getAttribute("style") ?? "", href, parents));
      // Without a doctype HTML is laid out as browsers of 1998 did, and XHTML never is.
      const doctype = type === MIME.HTML && !doc.doctype ? "<!DOCTYPE html>" : "";
      return this.createURL(href, doctype + new XMLSerializer().serializeToString(doc), type, parent);
    }
    const result =
      mediaType === MIME.CSS
        ? await this.#replaceCSS(text, href, parents)
        : await this.#replaceString(text, href, parents);
    return this.createURL(href, result, mediaType, parent);
  }
  /** Styles written in a document are the book's stylesheet as much as a file of them is, and whoever adapts one adapts the other. */
  async #replaceInlineCSS(text: string, href: string, parents: string[]): Promise<string> {
    const detail: ResourceTransformDetail = {
      name: href,
      type: MIME.CSS,
      data: await this.#replaceCSS(text, href, parents),
    };
    this.eventTarget.dispatchEvent(new CustomEvent<ResourceTransformDetail>("data", { detail }));
    const data = await detail.data;
    return typeof data === "string" ? data : data.text();
  }
  async #replaceCSS(text: string, href: string, parents: string[]) {
    const urls = await replaceSeries(
      text,
      /url\(\s*["']?([^'"\n]*?)\s*["']?\s*\)/gi,
      async ([, url]) => `url("${await this.#loadHref(url, href, parents)}")`,
    );
    return replaceSeries(
      urls,
      /@import\s*["']([^"'\n]*?)["']/gi,
      async ([, url]) => `@import "${await this.#loadHref(url, href, parents)}"`,
    );
  }
  async #replaceString(text: string, href: string, parents: string[]) {
    const assets = new Map<string, ManifestItem>();
    for (const asset of this.resources.manifest) {
      if (asset.href === href) continue;
      const relative = pathRelative(pathDirname(href), asset.href);
      const root = "/" + asset.href;
      for (const path of [relative, encodeURI(relative), root, encodeURI(root)]) assets.set(path, asset);
    }
    if (!assets.size) return text;
    const pattern = new RegExp(Array.from(assets.keys(), regexEscape).join("|"), "g");
    return replaceSeries(
      text,
      pattern,
      async ([match]) => (await this.loadItem(assets.get(match), [...parents, href])) ?? "",
    );
  }
  unloadItem(item: ManifestItem) {
    this.#unref(item.href);
  }
  destroy() {
    this.#destroyed = true;
    for (const url of this.#cache.values()) URL.revokeObjectURL(url);
    this.#cache.clear();
    this.#children.clear();
    this.#refCount.clear();
  }
}
