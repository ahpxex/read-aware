import { asPicture, comicPages, loadPicture } from "./comic-pages.js";
import { BookParseError, isParseFailure } from "./errors.js";

export type ComicArchiveLoader = {
  entries: ReadonlyArray<{ filename: string }>;
  loadBlob: (name: string) => Blob | null | Promise<Blob | null>;
  getSize: (name: string) => number;
  /** READAWARE: a URL the page image can be loaded from as it is (see `Archive.resourceURL`). */
  resourceURL?: (name: string) => string | null;
};

/** READAWARE: how many damaged pages a cover is looked for behind. */
const COVER_TRIES = 5;

const escapeAttribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export const makeComicBook = (
  { entries, loadBlob, getSize, resourceURL }: ComicArchiveLoader,
  file: { name?: string },
) => {
  const cache = new Map<string, Promise<string>>();
  const urls = new Map<string, string[]>();
  // READAWARE: kept while its page is, so that the page's own picture is the one already loaded.
  const pictures = new Map<string, HTMLImageElement>();
  // READAWARE: loads not given back yet; a page can be shown by a frame on
  // its way out and the one replacing it at once.
  const uses = new Map<string, number>();
  const load = async (name: string): Promise<string> => {
    const url = await open(name);
    uses.set(name, (uses.get(name) ?? 0) + 1);
    return url;
  };
  const bytesOf = async (name: string): Promise<Blob> => {
    const blob = await loadBlob(name);
    if (!blob) throw new BookParseError(`Comic page is missing: ${name}`);
    return asPicture(blob, name);
  };
  /** READAWARE: the picture of a page and where it is; `owned` when the address is ours to give back. */
  const pictureOf = async (name: string) => {
    // An image served where it is needs no copy of its bytes here.
    const served = resourceURL?.(name);
    if (served)
      try {
        return { src: served, owned: false, image: await loadPicture(served, name) };
      } catch (error) {
        // Which of the two it was: a page that is not there to be read, or one that is no picture.
        await bytesOf(name);
        throw error;
      }
    const src = URL.createObjectURL(await bytesOf(name));
    try {
      return { src, owned: true, image: await loadPicture(src, name) };
    } catch (error) {
      URL.revokeObjectURL(src);
      throw error;
    }
  };
  const open = (name: string): Promise<string> => {
    const cached = cache.get(name);
    if (cached) return cached;
    const pending: Promise<string> = Promise.resolve()
      .then(async () => {
        const { src, owned, image } = await pictureOf(name);
        if (cache.get(name) !== pending) {
          if (owned) URL.revokeObjectURL(src);
          throw new Error("Comic page load was cancelled");
        }
        const page = URL.createObjectURL(
          new Blob(
            [
              `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin: 0"><img src="${escapeAttribute(src)}"></body></html>`,
            ],
            { type: "text/html" },
          ),
        );
        urls.set(name, owned ? [src, page] : [page]);
        pictures.set(name, image);
        return page;
      })
      .catch((error: unknown) => {
        if (cache.get(name) === pending) cache.delete(name);
        throw error;
      });
    cache.set(name, pending);
    return pending;
  };
  const close = (name: string) => {
    urls.get(name)?.forEach?.((url) => URL.revokeObjectURL(url));
    urls.delete(name);
    pictures.delete(name);
    cache.delete(name);
    uses.delete(name);
  };
  const unload = (name: string) => {
    const left = (uses.get(name) ?? 0) - 1;
    if (left > 0) uses.set(name, left);
    else close(name);
  };

  const files = comicPages(entries.map((entry) => entry.filename));
  if (!files.length) throw new BookParseError("No supported image files in archive");
  /** READAWARE: the first page that is a picture, when those before it are damaged. */
  const getCover = async (): Promise<Blob | null> => {
    for (const name of files.slice(0, COVER_TRIES)) {
      const blob = await loadBlob(name);
      if (!blob) continue;
      const picture = asPicture(blob, name);
      const src = URL.createObjectURL(picture);
      try {
        await loadPicture(src, name);
        return picture;
      } catch (error) {
        if (!isParseFailure(error)) throw error;
      } finally {
        URL.revokeObjectURL(src);
      }
    }
    return null;
  };

  const sections = files.map((name) => ({
    id: name,
    load: () => load(name),
    createDocument: () => {
      const doc = document.implementation.createHTMLDocument();
      const image = doc.createElement("img");
      image.setAttribute("src", name);
      doc.body.append(image);
      return doc;
    },
    loadImage: () => loadBlob(name),
    unload: () => unload(name),
    size: getSize(name),
  }));
  // The first page wins, as a linear search would find it; a comic can hold thousands of pages.
  const pageIndex = new Map<string, number>();
  for (const [index, section] of sections.entries()) if (!pageIndex.has(section.id)) pageIndex.set(section.id, index);
  return {
    getCover,
    metadata: { title: file.name },
    sections,
    toc: files.map((name) => ({ label: name, href: name })),
    rendition: { layout: "pre-paginated" as const },
    resolveHref: (href: string) => ({ index: pageIndex.get(href) ?? -1 }),
    splitTOCHref: (href: string): [string, null] => [href, null],
    getTOCFragment: (doc: Document) => doc.documentElement,
    destroy: () => {
      for (const name of cache.keys()) close(name);
    },
  };
};
