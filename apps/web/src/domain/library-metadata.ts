/**
 * Descriptive metadata, tags and the user's rating (docs/features/book-metadata.md).
 *
 * Reads come from the native projection (resolved by source); writes are
 * domain events committed through the log, like every other library write.
 * Desktop-only, as the rest of the library store.
 */
import {
  AppError,
  checkedMetadataFields,
  checkedRating,
  checkedTagName,
  isValidMetadataFieldKey,
  normalizeBookMetadataListQuery,
  tagKey,
  TAGS_PER_BOOK,
  type BookMetadataListQuery,
  type BookMetadataRecord,
  type BookMetadataValues,
  type MetadataFields,
  type TagSummary,
} from "@read-aware/core";
import type { DomainActor } from "../platform/domain-actor";
import { commitDomainEvents, type DomainEventDraft } from "../platform/domain-events";
import { isTauri } from "../platform/environment";
import { invoke } from "../platform/ipc";
import { inAggregateWriteOrder } from "../platform/aggregate-write-order";

/** The parts of the shelf row these writes check. */
type BookRow = { id: string; tags?: string[]; rating?: number | null };

/** What extracting a book's fields from its local file found (crates/store import.rs). */
export type FileMetadataOutcome =
  { status: "native"; fields: MetadataFields; version: number } | { status: "engine" } | { status: "unavailable" };

function assertDesktop(what: string) {
  if (!isTauri()) throw new Error(`${what} is desktop-only — the browser build is a UI shell without storage.`);
}

export async function getBookMetadata(bookId: string): Promise<BookMetadataRecord | null> {
  if (!isTauri()) return null;
  return invoke<BookMetadataRecord | null>("library_get_book_metadata", { bookId });
}

export async function listBookMetadata(query: BookMetadataListQuery): Promise<BookMetadataValues[]> {
  const { bookIds, fields } = normalizeBookMetadataListQuery(query);
  if (!isTauri() || !bookIds.length) return [];
  return invoke<BookMetadataValues[]>("library_list_book_metadata", { bookIds, fields });
}

export async function listTags(): Promise<TagSummary[]> {
  if (!isTauri()) return [];
  return invoke<TagSummary[]>("library_list_tags");
}

export async function booksNeedingExtraction(): Promise<string[]> {
  if (!isTauri()) return [];
  return invoke<string[]>("library_books_needing_extraction");
}

export async function extractFileMetadata(bookId: string): Promise<FileMetadataOutcome> {
  assertDesktop("Extracting book metadata");
  return invoke<FileMetadataOutcome>("library_extract_file_metadata", { bookId });
}

async function requireBook(bookId: string): Promise<BookRow> {
  const book = await invoke<BookRow | null>("library_get_book", { id: bookId });
  if (!book) throw new AppError("library/book-not-found", `No book ${bookId}`);
  return book;
}

/** Every book of `ids` (deduplicated), read in one call; any missing one fails the whole write. */
async function requireBooks(ids: readonly string[]): Promise<BookRow[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 1) return [await requireBook(unique[0]!)];
  const rows = await invoke<BookRow[]>("library_get_books", { ids: unique });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return unique.map((id) => {
    const row = byId.get(id);
    if (!row) throw new AppError("library/book-not-found", `No book ${id}`);
    return row;
  });
}

/** A change to the user's field values: set (null = explicitly empty) and reset to automatic. */
export type FieldsChange = { fields?: Record<string, unknown>; reset?: string[] };
/** Tags to add to and remove from each book. */
export type TagsChange = { add?: readonly string[]; remove?: readonly string[] };

/** The same edit applied to several books at once (the shelf's batch edit). Absent parts stay as they are. */
export type BooksEdit = FieldsChange & {
  tags?: TagsChange;
  /** The user's rating for every book; null clears it. */
  rating?: number | null;
};

type CheckedFields = { fields: Record<string, unknown>; reset: string[] };

function checkedFieldsChange(change: FieldsChange): CheckedFields {
  const fields = checkedMetadataFields(change.fields ?? {}, { allowNull: true });
  const reset = [...new Set(change.reset ?? [])];
  for (const key of reset) {
    if (!isValidMetadataFieldKey(key)) throw new AppError("library/invalid-metadata", `Unknown field ${key}`);
    if (key in fields) throw new AppError("library/invalid-metadata", `${key} is both set and reset`);
  }
  return { fields, reset };
}

function fieldsDraft(bookId: string, { fields, reset }: CheckedFields, origin?: DomainActor): DomainEventDraft | null {
  if (!Object.keys(fields).length && !reset.length) return null;
  const authors = fields.authors;
  return {
    type: "book.metadataEdited",
    payload: {
      bookId,
      // Editing the authors also rewrites the shelf's author line.
      ...(Array.isArray(authors) && authors.length ? { author: (authors as string[]).join(", ") } : {}),
      ...(Object.keys(fields).length ? { fields } : {}),
      ...(reset.length ? { reset } : {}),
    },
    origin,
  };
}

type CheckedTags = { add: string[]; remove: string[] };

function checkedTagsChange(change: TagsChange): CheckedTags {
  const add = uniqueTags(change.add ?? []);
  const remove = uniqueTags(change.remove ?? []).filter((name) => !add.some((added) => tagKey(added) === tagKey(name)));
  return { add, remove };
}

/** The book's tagging event, or null when the change leaves its tags as they are. */
function tagsDraft(book: BookRow, { add, remove }: CheckedTags, origin?: DomainActor): DomainEventDraft | null {
  const before = new Set((book.tags ?? []).map(tagKey));
  const kept = new Set(before);
  for (const name of remove) kept.delete(tagKey(name));
  for (const name of add) kept.add(tagKey(name));
  if (kept.size === before.size && [...kept].every((key) => before.has(key))) return null;
  if (kept.size > TAGS_PER_BOOK)
    throw new AppError("library/too-many-tags", `A book carries at most ${TAGS_PER_BOOK} tags`);
  const added = add.filter((name) => !before.has(tagKey(name)));
  const removed = remove.filter((name) => before.has(tagKey(name)));
  return {
    type: "book.tagsChanged",
    payload: {
      bookId: book.id,
      ...(added.length ? { add: added } : {}),
      ...(removed.length ? { remove: removed } : {}),
    },
    origin,
  };
}

function ratingDraft(book: BookRow, rating: number | null, origin?: DomainActor): DomainEventDraft | null {
  if ((book.rating ?? null) === rating) return null;
  return { type: "book.rated", payload: { bookId: book.id, rating }, origin };
}

/**
 * Set (or explicitly empty, with null) the user's value of descriptive
 * fields, and drop the user's value of `reset` fields so they resolve
 * automatically again. Editing `authors` also updates the shelf's author line.
 */
export async function editBookMetadataFields(
  bookId: string,
  change: FieldsChange,
  origin?: DomainActor,
): Promise<BookMetadataRecord | null> {
  assertDesktop("Editing book metadata");
  return inAggregateWriteOrder("book", [bookId], async () => {
    await requireBook(bookId);
    const draft = fieldsDraft(bookId, checkedFieldsChange(change), origin);
    if (draft) await commitDomainEvents(draft);
    return getBookMetadata(bookId);
  });
}

/** Add and remove tags on any number of books in one commit. */
export async function changeBookTags(
  bookIds: readonly string[],
  change: TagsChange,
  origin?: DomainActor,
): Promise<void> {
  assertDesktop("Tagging books");
  if (!bookIds.length) throw new AppError("library/invalid-metadata", "Tag at least one book");
  const tags = checkedTagsChange(change);
  if (!tags.add.length && !tags.remove.length) return;
  // Each book's tags are read as the edits before this one left them.
  await inAggregateWriteOrder("book", bookIds, async () => {
    const drafts = (await requireBooks(bookIds)).map((book) => tagsDraft(book, tags, origin));
    await commitDomainEvents(...drafts.filter((draft) => draft !== null));
  });
}

/**
 * Apply one edit to several books in a single commit: either every book
 * takes it or none does. Parts that would not change a book write nothing
 * for it.
 */
export async function editBooks(bookIds: readonly string[], edit: BooksEdit, origin?: DomainActor): Promise<void> {
  assertDesktop("Editing books");
  if (!bookIds.length) throw new AppError("library/invalid-metadata", "Edit at least one book");
  const fields = checkedFieldsChange(edit);
  const tags = checkedTagsChange(edit.tags ?? {});
  const rating = edit.rating === undefined ? undefined : checkedRating(edit.rating);
  await inAggregateWriteOrder("book", bookIds, async () => {
    const drafts: DomainEventDraft[] = [];
    for (const book of await requireBooks(bookIds)) {
      const parts = [
        fieldsDraft(book.id, fields, origin),
        tagsDraft(book, tags, origin),
        rating === undefined ? null : ratingDraft(book, rating, origin),
      ];
      for (const draft of parts) if (draft) drafts.push(draft);
    }
    await commitDomainEvents(...drafts);
  });
}

function uniqueTags(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = checkedTagName(raw);
    if (seen.has(tagKey(name))) continue;
    seen.add(tagKey(name));
    out.push(name);
  }
  return out;
}

/** Rename a tag on every book; renaming onto an existing tag merges the two. */
export async function renameTag(from: string, to: string, origin?: DomainActor): Promise<void> {
  assertDesktop("Renaming a tag");
  const source = checkedTagName(from);
  const target = checkedTagName(to);
  if (source === target) return;
  if (!(await listTags()).some((tag) => tagKey(tag.name) === tagKey(source)))
    throw new AppError("library/book-not-found", `No tag ${source}`);
  await commitDomainEvents({ type: "tag.renamed", payload: { from: source, to: target }, origin });
}

/** Take a tag off every book. */
export async function removeTag(name: string, origin?: DomainActor): Promise<void> {
  assertDesktop("Removing a tag");
  await commitDomainEvents({ type: "tag.removed", payload: { name: checkedTagName(name) }, origin });
}

export async function rateBook(bookId: string, rating: number | null, origin?: DomainActor): Promise<void> {
  assertDesktop("Rating a book");
  // Whether the rating changes is read as the edits before this one left the book.
  await inAggregateWriteOrder("book", [bookId], async () => {
    const draft = ratingDraft(await requireBook(bookId), checkedRating(rating), origin);
    if (draft) await commitDomainEvents(draft);
  });
}

/** Record the file's descriptive fields (native or engine extraction). */
export async function recordExtractedMetadata(
  bookId: string,
  fields: MetadataFields,
  version: number,
  origin: DomainActor = "system",
): Promise<void> {
  assertDesktop("Recording book metadata");
  await commitDomainEvents({
    type: "book.metadataExtracted",
    payload: { bookId, fields: checkedMetadataFields(fields, { allowNull: false }), version },
    origin,
  });
}

/** Record one provider's values for a book, replacing its earlier ones. */
export async function recordProvidedMetadata(
  bookId: string,
  providerId: string,
  fields: MetadataFields,
  origin: DomainActor,
): Promise<void> {
  assertDesktop("Recording provided metadata");
  await requireBook(bookId);
  await commitDomainEvents({
    type: "book.metadataProvided",
    payload: { bookId, providerId, fields: checkedMetadataFields(fields, { allowNull: false, namespace: providerId }) },
    origin,
  });
}
