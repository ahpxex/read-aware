export type ComicArchiveLoader = {
  entries: ReadonlyArray<{ filename: string }>;
  loadBlob: (name: string) => Blob | null | Promise<Blob | null>;
  getSize: (name: string) => number;
  /** READAWARE: a URL the page image can be loaded from as it is (see `Archive.resourceURL`). */
  resourceURL?: (name: string) => string | null;
};

const escapeAttribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export const makeComicBook = (
  { entries, loadBlob, getSize, resourceURL }: ComicArchiveLoader,
  file: { name?: string },
) => {
  const cache = new Map<string, Promise<string>>();
  const urls = new Map<string, string[]>();
  const load = (name: string): Promise<string> => {
    const cached = cache.get(name);
    if (cached) return cached;
    const pending: Promise<string> = Promise.resolve()
      .then(async () => {
        // READAWARE: an image served where it is needs no copy of its bytes here.
        let src = resourceURL?.(name) ?? null;
        const owned: string[] = [];
        if (!src) {
          const blob = await loadBlob(name);
          if (!blob) throw new Error(`Comic page is missing: ${name}`);
          if (cache.get(name) !== pending) throw new Error("Comic page load was cancelled");
          src = URL.createObjectURL(blob);
          owned.push(src);
        }
        const page = URL.createObjectURL(
          new Blob(
            [
              `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin: 0"><img src="${escapeAttribute(src)}"></body></html>`,
            ],
            { type: "text/html" },
          ),
        );
        urls.set(name, [...owned, page]);
        return page;
      })
      .catch((error: unknown) => {
        if (cache.get(name) === pending) cache.delete(name);
        throw error;
      });
    cache.set(name, pending);
    return pending;
  };
  const unload = (name: string) => {
    urls.get(name)?.forEach?.((url) => URL.revokeObjectURL(url));
    urls.delete(name);
    cache.delete(name);
  };

  const exts = [".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp", ".svg", ".jxl", ".avif"];
  const files = entries
    .map((entry) => entry.filename)
    .filter((name) => exts.some((ext) => name.endsWith(ext)))
    .sort(new Intl.Collator([], { numeric: true }).compare);
  if (!files.length) throw new Error("No supported image files in archive");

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
    getCover: () => loadBlob(files[0]),
    metadata: { title: file.name },
    sections,
    toc: files.map((name) => ({ label: name, href: name })),
    rendition: { layout: "pre-paginated" as const },
    resolveHref: (href: string) => ({ index: pageIndex.get(href) ?? -1 }),
    splitTOCHref: (href: string): [string, null] => [href, null],
    getTOCFragment: (doc: Document) => doc.documentElement,
    destroy: () => {
      for (const name of cache.keys()) unload(name);
    },
  };
};
