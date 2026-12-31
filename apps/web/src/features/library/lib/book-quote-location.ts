/**
 * Where passages quoted elsewhere occur in a library book: the engine reads
 * each section once for every quote (`locateContentQuotes`), and each match
 * comes back as the range and text the annotation commands accept, so an
 * imported highlight anchors exactly as one made in the reader.
 */
import type { BookTextRange } from "@read-aware/core";
import { loadContentNavigation } from "@/features/reader/runtime";
import { withBookContent } from "./book-content-source";

export type BookQuoteMatch = {
  range: BookTextRange;
  /** The book's own text of the passage, as readBookRange returns it. */
  text: string;
  sectionIndex: number;
  /** Position in the section's text, for ordering matches. */
  offset: number;
};
export type BookQuoteResult = { matches: BookQuoteMatch[]; incomplete: boolean };
export type BookQuoteLocations = {
  contentVersion: string;
  results: BookQuoteResult[];
  /** Section ids (hrefs) in spine order, for hints that name a document. */
  sectionIds: string[];
  /** Sections beyond the content query budget, which were not searched. */
  skippedSections: number;
};

/** Matches kept per quote: enough to break a tie between a few, bounded for a short quote. */
export const MAX_QUOTE_MATCHES = 16;

export function locateBookQuotes(
  bookId: string,
  quotes: readonly string[],
  signal?: AbortSignal,
): Promise<BookQuoteLocations> {
  return withBookContent(bookId, undefined, signal, async ({ book, contentVersion }) => {
    const { locateContentQuotes } = await loadContentNavigation();
    const { results, skippedSections } = await locateContentQuotes(
      book,
      quotes,
      { maxMatches: MAX_QUOTE_MATCHES },
      signal,
    );
    return {
      contentVersion,
      sectionIds: book.sections.map((section) => String(section.id ?? "")),
      skippedSections,
      results: results.map(({ matches, incomplete }) => ({
        incomplete,
        matches: matches.map((match) => ({
          range: {
            bookId,
            contentVersion,
            cfi: match.cfi,
            ...(match.textQuote ? { textQuote: match.textQuote } : {}),
          },
          text: match.text,
          sectionIndex: match.sectionIndex,
          offset: match.offset,
        })),
      })),
    };
  });
}
