import type { FoliateBook } from "@/features/reader/lib/foliate-engine";

/** Chapter extraction may retain either a resolved href or a canonical spine id. */
export async function contentSections(
  book: FoliateBook,
  hrefs: readonly string[] | undefined,
  signal?: AbortSignal,
): Promise<Set<number>> {
  const indices = new Set<number>();
  if (hrefs === undefined) {
    book.sections.forEach((section, index) => {
      if (section.linear !== "no") indices.add(index);
    });
  } else {
    // The first section of each id, as a scan for it would find; built once
    // rather than scanning every section for each of thousands of hrefs.
    const byId = new Map<unknown, number>();
    book.sections.forEach((section, index) => {
      if (!byId.has(section.id)) byId.set(section.id, index);
    });
    for (const href of hrefs) {
      signal?.throwIfAborted();
      const resolved = await book.resolveHref?.(href);
      if (resolved && Number.isInteger(resolved.index) && book.sections[resolved.index]) indices.add(resolved.index);
      const index = byId.get(href);
      if (index !== undefined) indices.add(index);
    }
  }
  signal?.throwIfAborted();
  return indices;
}
