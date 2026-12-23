/**
 * Pages of a listing, bounded by what they cost the model rather than by a
 * count of rows: a row can be a tag or a book with its tags and series, and a
 * library can hold tens of thousands of either.
 */

/** The most a listing returns at once, in serialized characters: about ninety books. */
export const PAGE_CHARS = 32_000;

export interface Page<T> {
  page: T[];
  /** All the items, before paging. */
  total: number;
  /** Pass as offset to continue; null when this page ends the list. */
  nextOffset: number | null;
}

/** As many whole items from `offset` on as `limit` and the budget allow, and at least one. */
export function pageOf<T>(
  items: readonly T[],
  { offset = 0, limit = Infinity, chars = PAGE_CHARS }: { offset?: number; limit?: number; chars?: number } = {},
): Page<T> {
  const page: T[] = [];
  let size = 0;
  for (let index = offset; index < items.length && page.length < limit; index++) {
    size += (JSON.stringify(items[index]) ?? "").length + 1;
    if (page.length && size > chars) break;
    page.push(items[index]!);
  }
  const next = offset + page.length;
  return { page, total: items.length, nextOffset: next < items.length ? next : null };
}
