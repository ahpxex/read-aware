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
  // READAWARE: loads not given back yet; a page can be shown by a frame on
  // its way out and the one replacing it at once.
  const uses = new Map<string, number>();
  const load = async (name: string): Promise<string> => {
    const url = await open(name);
    uses.set(name, (uses.get(name) ?? 0) + 1);
    return url;
  };
  const open = (name: string): Promise<string> => {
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
  const close = (name: string) => {
    urls.get(name)?.forEach?.((url) => URL.revokeObjectURL(url));
    urls.delete(name);
    cache.delete(name);
    uses.delete(name);
  };
  const unload = (name: string) => {
    const left = (uses.get(name) ?? 0) - 1;
    if (left > 0) uses.set(name, left);
    else close(name);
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
      for (const name of cache.keys()) close(name);
    },
  };
};
