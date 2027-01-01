import type { Id } from "./entities";
import type { ChapterHit } from "./text-search";

/** Derived prose, not an engine Location or a renderable Range. */
export type BookTextHit = ChapterHit & { bookId: Id };

export interface BookTextSearch {
  /**
   * 1-12 nonblank variants, at most 1024 characters each. Letter case and curved
   * quotation marks make no difference; a variant with capitals ("US") finds the
   * places written just so before the others ("us"), which come after every variant's.
   */
  queries: string[];
  /** Omit to scan only locally persisted indexes across the shelf. */
  bookId?: string;
  /** Inclusive chapter ceiling; -1 searches no chapters. Requires bookId. */
  throughChapterIndex?: number;
  /** 1-100, default 16. This caps results, not total scanning work. */
  limit?: number;
}

/** A search of the texts stored on this device, across the shelf or the books named. */
export interface ShelfTextSearch {
  /** As in `BookTextSearch`. */
  queries: string[];
  /** Only these books, at most 1000; omit for the whole shelf. */
  bookIds?: string[];
  /** 1-100, default 16. */
  limit?: number;
}

/** What a shelf search found, and what it covered: no hit means nothing about a book that was not read. */
export interface ShelfTextSearchResult {
  /** Exact hits first, those written as asked for leading; every book with a match gets a few before any book gets more. */
  hits: BookTextHit[];
  /** Books whose text was read. */
  searched: number;
  /** Books with no current text on this device; it is made when a book is opened, prepared or searched by itself. */
  withoutText: number;
  /** Books left unread because the answer was already full. */
  notReached: number;
  /** The books read hold more hits than were returned. */
  truncated: boolean;
}
