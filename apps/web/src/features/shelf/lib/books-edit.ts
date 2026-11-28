import { tagKey } from "@read-aware/core";
import type { BooksEdit } from "../../../domain/library-metadata";
import type { LibraryBook } from "../../library";

/** The standard fields a batch edit offers: the ones books of a series or a publisher share. */
export const BATCH_FIELDS = ["authors", "series", "publisher", "language"] as const;
export type BatchField = (typeof BATCH_FIELDS)[number];

/**
 * What a batch edit does to one field on every selected book: leave each
 * book's own value, set one value, empty it explicitly, or drop the user's
 * value so the field resolves from the file and providers again.
 */
export type BatchFieldMode = { kind: "keep" } | { kind: "set"; value: string } | { kind: "clear" } | { kind: "reset" };

export type BatchDraft = {
  fields: Record<BatchField, BatchFieldMode>;
  addTags: string[];
  removeTags: string[];
  /** undefined leaves each book's rating; null clears every rating. */
  rating: number | null | undefined;
};

export const emptyBatchDraft = (): BatchDraft => ({
  fields: {
    authors: { kind: "keep" },
    series: { kind: "keep" },
    publisher: { kind: "keep" },
    language: { kind: "keep" },
  },
  addTags: [],
  removeTags: [],
  rating: undefined,
});

/** Names in an author line, split the way the single-book form splits them. */
export const splitNames = (value: string): string[] =>
  value
    .split(/[,，、;；]/)
    .map((name) => name.trim())
    .filter(Boolean);

/** The domain edit for a draft; a set field whose text is blank leaves the field alone. */
export function booksEditOf(draft: BatchDraft): BooksEdit {
  const fields: Record<string, unknown> = {};
  const reset: string[] = [];
  for (const field of BATCH_FIELDS) {
    const mode = draft.fields[field];
    if (mode.kind === "clear") fields[field] = null;
    else if (mode.kind === "reset") reset.push(field);
    else if (mode.kind === "set") {
      const value = mode.value.trim();
      if (!value) continue;
      if (field === "authors") {
        const names = splitNames(value);
        if (names.length) fields.authors = names;
      } else fields[field] = value;
    }
  }
  const add = draft.addTags;
  const remove = draft.removeTags.filter((name) => !add.some((added) => tagKey(added) === tagKey(name)));
  return {
    ...(Object.keys(fields).length ? { fields } : {}),
    ...(reset.length ? { reset } : {}),
    ...(add.length || remove.length
      ? { tags: { ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) } }
      : {}),
    ...(draft.rating !== undefined ? { rating: draft.rating } : {}),
  };
}

/** Whether saving the draft would change anything. */
export const isEmptyBooksEdit = (edit: BooksEdit): boolean =>
  !edit.fields && !edit.reset && !edit.tags && edit.rating === undefined;

/** The tags the selected books carry, with how many carry each, most common first. */
export function selectionTags(books: readonly Pick<LibraryBook, "tags">[]): { name: string; count: number }[] {
  const byKey = new Map<string, { name: string; count: number }>();
  for (const book of books)
    for (const name of book.tags ?? []) {
      const entry = byKey.get(tagKey(name));
      if (entry) entry.count += 1;
      else byKey.set(tagKey(name), { name, count: 1 });
    }
  return [...byKey.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** The value every selected book shares on the shelf row, if they all share one. */
export function sharedValue(books: readonly LibraryBook[], field: BatchField): string | null {
  const valueOf = (book: LibraryBook): string | null | undefined => {
    if (field === "authors") return book.author || null;
    if (field === "series") return book.series ?? null;
    // Publisher and language are not on the shelf row.
    return undefined;
  };
  const first = books[0] ? valueOf(books[0]) : undefined;
  if (!first) return null;
  return books.every((book) => valueOf(book) === first) ? first : null;
}
