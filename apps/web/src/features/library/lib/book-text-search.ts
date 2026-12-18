import { AppError, type BookTextSearch, type BookTextHit, type ChapterHit } from "@read-aware/core";
import type { BookTextSearchInput } from "./book-text-storage";

export interface BookTextSearchSource {
  list(): Promise<{ id: string }[]>;
  /** Search one book's current chapters, extracting them first when needed. */
  search(bookId: string, input: BookTextSearchInput, signal?: AbortSignal): Promise<ChapterHit[]>;
  /** Search a book's published chapters; empty when it has none. */
  searchPersisted(bookId: string, input: BookTextSearchInput, signal?: AbortSignal): Promise<ChapterHit[]>;
}

function validate(input: BookTextSearch): Required<Pick<BookTextSearch, "queries" | "limit">> & BookTextSearch {
  if (
    !input ||
    !Array.isArray(input.queries) ||
    input.queries.length < 1 ||
    input.queries.length > 12 ||
    input.queries.some((q) => typeof q !== "string" || !q.trim() || q.length > 1024) ||
    (input.bookId !== undefined && (typeof input.bookId !== "string" || !input.bookId.trim())) ||
    (input.throughChapterIndex !== undefined &&
      (!Number.isSafeInteger(input.throughChapterIndex) || input.throughChapterIndex < -1 || !input.bookId)) ||
    (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100))
  ) {
    throw new AppError(
      "library/invalid-query",
      "Invalid derived-text search queries, book, chapter ceiling, or result limit",
    );
  }
  return { ...input, queries: [...new Set(input.queries.map((q) => q.trim()))], limit: input.limit ?? 16 };
}

/**
 * One implementation for Agent ports and permission-gated plugin queries. The
 * matching itself runs where the text is stored (`searchChapters` defines it).
 */
export async function searchBookText(
  source: BookTextSearchSource,
  raw: BookTextSearch,
  signal?: AbortSignal,
): Promise<BookTextHit[]> {
  const input = validate(raw);
  const active = () => {
    if (signal?.aborted) throw new AppError("library/cancelled", "Book text search was cancelled");
  };
  const guarded = async (search: Promise<ChapterHit[]>) => {
    try {
      return await search;
    } catch (error) {
      active();
      throw error;
    }
  };
  active();
  if (input.bookId) {
    // A ceiling before the first chapter admits nothing.
    if (input.throughChapterIndex === -1) return [];
    const bookId = input.bookId;
    const hits = await guarded(
      source.search(
        bookId,
        { queries: input.queries, limit: input.limit, throughChapterIndex: input.throughChapterIndex },
        signal,
      ),
    );
    active();
    return hits.map((hit) => ({ ...hit, bookId }));
  }
  const books = await source.list();
  active();
  const results: BookTextHit[] = [];
  for (const book of books) {
    const hits = await guarded(
      source.searchPersisted(book.id, { queries: input.queries, limit: input.limit - results.length }, signal),
    );
    active();
    results.push(...hits.map((hit) => ({ ...hit, bookId: book.id })));
    if (results.length >= input.limit) break;
  }
  return results;
}
