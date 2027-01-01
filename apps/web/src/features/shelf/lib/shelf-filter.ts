import type { PluginShelfGroups } from "@/features/plugins/runtime";
import type { LibraryBook } from "@/features/library";
import type { ShelfFilter } from "../state/shelf-scope";
import { isPluginShelfKey } from "./shelf-view";

/** The groups a book is in, by each of the shelf's own groupings. */
const OWN: Record<string, (book: LibraryBook) => string> = {
  collection: (book) => book.collectionId ?? "",
  author: (book) => book.author,
  status: (book) => book.readingStatus,
  format: (book) => book.format ?? "",
};

export const isFiltered = (filter: ShelfFilter): boolean => Object.values(filter).some((groups) => groups.length > 0);

/** The plugins' groupings a filter names: each has to say which books are in the groups. */
export const filterFacets = (filter: ShelfFilter): string[] =>
  Object.keys(filter)
    .filter((grouping) => isPluginShelfKey(grouping) && filter[grouping]!.length > 0)
    .sort();

/**
 * The books in one of the groups named, for every grouping named. A plugin's
 * grouping that gives no answer, its plugin not running, holds nothing back.
 */
export function filterBooks(
  books: LibraryBook[],
  filter: ShelfFilter,
  facets: ReadonlyMap<string, PluginShelfGroups>,
): LibraryBook[] {
  const tests = Object.entries(filter).flatMap(([grouping, groups]): ((book: LibraryBook) => boolean)[] => {
    if (groups.length === 0) return [];
    const wanted = new Set(groups);
    const own = Object.hasOwn(OWN, grouping) ? OWN[grouping] : undefined;
    if (own) return [(book) => wanted.has(own(book))];
    const facet = facets.get(grouping);
    return facet ? [(book) => facet.books[book.id]?.some((group) => wanted.has(group)) ?? false] : [];
  });
  return tests.length ? books.filter((book) => tests.every((test) => test(book))) : books;
}
