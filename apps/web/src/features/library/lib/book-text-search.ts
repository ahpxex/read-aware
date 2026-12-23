import {
  AppError,
  type BookTextHit,
  type BookTextSearch,
  type ChapterHit,
  type ShelfTextSearch,
  type ShelfTextSearchResult,
} from "@read-aware/core";
import type { BookTextSearchInput, ShelfTextSearchInput } from "./book-text-storage";

export interface BookTextSearchSource {
  /** Search one book's current chapters, extracting them first when needed. */
  search(bookId: string, input: BookTextSearchInput, signal?: AbortSignal): Promise<ChapterHit[]>;
  /** Search the texts already stored, of the whole shelf or of the books named. */
  searchShelf(
    input: Omit<ShelfTextSearchInput, "virtualVersions">,
    signal?: AbortSignal,
  ): Promise<ShelfTextSearchResult>;
}

/** The books one shelf search may name. */
export const MAX_SHELF_SEARCH_BOOKS = 1000;

const isId = (value: unknown) => typeof value === "string" && value.trim() !== "";
const invalid = () =>
  new AppError("library/invalid-query", "Invalid derived-text search queries, books, chapter ceiling, or result limit");

function validate(input: { queries: string[]; limit?: number }): { queries: string[]; limit: number } {
  if (
    !input ||
    !Array.isArray(input.queries) ||
    input.queries.length < 1 ||
    input.queries.length > 12 ||
    input.queries.some((q) => typeof q !== "string" || !q.trim() || q.length > 1024) ||
    (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100))
  )
    throw invalid();
  return { queries: [...new Set(input.queries.map((q) => q.trim()))], limit: input.limit ?? 16 };
}

/** The search's result, or `library/cancelled` once its caller gave up, whatever the store said then. */
async function cancellable<T>(signal: AbortSignal | undefined, search: () => Promise<T>): Promise<T> {
  const active = () => {
    if (signal?.aborted) throw new AppError("library/cancelled", "Book text search was cancelled");
  };
  active();
  try {
    const result = await search();
    active();
    return result;
  } catch (error) {
    active();
    throw error;
  }
}

/**
 * One implementation for Agent ports and permission-gated plugin queries. The
 * matching itself runs where the text is stored (`searchChapters` defines it).
 */
export async function searchBookText(
  source: BookTextSearchSource,
  input: BookTextSearch,
  signal?: AbortSignal,
): Promise<BookTextHit[]> {
  const { queries, limit } = validate(input);
  const { bookId, throughChapterIndex } = input;
  if (
    (bookId !== undefined && !isId(bookId)) ||
    (throughChapterIndex !== undefined &&
      (!Number.isSafeInteger(throughChapterIndex) || throughChapterIndex < -1 || !bookId))
  )
    throw invalid();
  if (!bookId) return (await searchShelfText(source, { queries, limit }, signal)).hits;
  return cancellable(signal, async () => {
    // A ceiling before the first chapter admits nothing.
    if (throughChapterIndex === -1) return [];
    const hits = await source.search(bookId, { queries, limit, throughChapterIndex }, signal);
    return hits.map((hit) => ({ ...hit, bookId }));
  });
}

/** Search the texts stored on this device; the answer says which books it could not speak for. */
export async function searchShelfText(
  source: Pick<BookTextSearchSource, "searchShelf">,
  input: ShelfTextSearch,
  signal?: AbortSignal,
): Promise<ShelfTextSearchResult> {
  const { queries, limit } = validate(input);
  const { bookIds } = input;
  if (
    bookIds !== undefined &&
    (!Array.isArray(bookIds) || !bookIds.length || bookIds.length > MAX_SHELF_SEARCH_BOOKS || !bookIds.every(isId))
  )
    throw invalid();
  return cancellable(signal, () =>
    source.searchShelf({ queries, limit, bookIds: bookIds ? [...new Set(bookIds)] : null }, signal),
  );
}
