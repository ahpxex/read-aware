import type { BookLocationSearch, BookLocationSearchPage, BookNavigationToc } from "@read-aware/core";
import { loadContentNavigation } from "../../reader/lib/foliate-engine";
import { withBookContent } from "./book-content-source";
import { navigationToc, searchLocationsInBook, validateLocationSearch } from "./book-location-search";
import { getStoredSearchIndexes } from "./book-text-store";
import { createLogger } from "../../../platform/logger";

const log = createLogger("book-content-navigation");

export function getBookNavigationToc(bookId: string, signal?: AbortSignal): Promise<BookNavigationToc> {
  return withBookContent(bookId, undefined, signal, ({ book, contentVersion }) =>
    navigationToc(book, bookId, contentVersion, signal),
  );
}

export function searchBookLocations(
  input: BookLocationSearch,
  signal?: AbortSignal,
  allowedHrefs?: readonly string[],
): Promise<BookLocationSearchPage> {
  validateLocationSearch(input);
  const allowed = allowedHrefs === undefined ? undefined : [...allowedHrefs];
  return withBookContent(input.bookId, input.contentVersion, signal, async ({ book, contentVersion }) => {
    const { searchContentSection } = await loadContentNavigation();
    const indexes = await getStoredSearchIndexes(input.bookId, contentVersion, book.sections.length, signal).catch(
      (error: unknown) => {
        signal?.throwIfAborted();
        // The indexes only spare reading sections: without them every section is read.
        log.warn("Reading the book's search indexes failed", error);
        return null;
      },
    );
    return searchLocationsInBook(book, contentVersion, input, searchContentSection, signal, {
      allowedHrefs: allowed,
      indexes,
    });
  });
}
