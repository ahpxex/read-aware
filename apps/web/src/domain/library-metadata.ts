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
  tagKey,
  TAGS_PER_BOOK,
  type BookMetadataRecord,
  type MetadataFields,
  type TagSummary,
} from "@read-aware/core";
import type { DomainActor } from "../platform/domain-actor";
import { commitDomainEvents, type DomainEventDraft } from "../platform/domain-events";
import { isTauri } from "../platform/environment";
import { invoke } from "../platform/ipc";

/** The parts of the shelf row these writes check. */
type BookRow = { id: string; tags?: string[]; rating?: number | null };

/** How many books one tagging call may touch. */
export const MAX_BOOKS_PER_TAGGING = 100;

/** What extracting a book's fields from its local file found (crates/store import.rs). */
export type FileMetadataOutcome =
  | { status: "native"; fields: MetadataFields; version: number }
  | { status: "engine" }
  | { status: "unavailable" };

function assertDesktop(what: string) {
  if (!isTauri()) throw new Error(`${what} is desktop-only — the browser build is a UI shell without storage.`);
}

export async function getBookMetadata(bookId: string): Promise<BookMetadataRecord | null> {
  if (!isTauri()) return null;
  return invoke<BookMetadataRecord | null>("library_get_book_metadata", { bookId });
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

/**
 * Set (or explicitly empty, with null) the user's value of descriptive
 * fields, and drop the user's value of `reset` fields so they resolve
 * automatically again. Editing `authors` also updates the shelf's author line.
 */
export async function editBookMetadataFields(
  bookId: string,
  change: { fields?: Record<string, unknown>; reset?: string[] },
  origin?: DomainActor,
): Promise<BookMetadataRecord | null> {
  assertDesktop("Editing book metadata");
  await requireBook(bookId);
  const fields = checkedMetadataFields(change.fields ?? {}, { allowNull: true });
  const reset = [...new Set(change.reset ?? [])];
  for (const key of reset) {
    if (!isValidMetadataFieldKey(key)) throw new AppError("library/invalid-metadata", `Unknown field ${key}`);
    if (key in fields) throw new AppError("library/invalid-metadata", `${key} is both set and reset`);
  }
  if (!Object.keys(fields).length && !reset.length) return getBookMetadata(bookId);
  const authors = fields.authors;
  await commitDomainEvents({
    type: "book.metadataEdited",
    payload: {
      bookId,
      ...(Array.isArray(authors) && authors.length ? { author: (authors as string[]).join(", ") } : {}),
      ...(Object.keys(fields).length ? { fields } : {}),
      ...(reset.length ? { reset } : {}),
    },
    origin,
  });
  return getBookMetadata(bookId);
}

/** Add and remove tags on up to 100 books in one commit. */
export async function changeBookTags(
  bookIds: readonly string[],
  change: { add?: readonly string[]; remove?: readonly string[] },
  origin?: DomainActor,
): Promise<void> {
  assertDesktop("Tagging books");
  const ids = [...new Set(bookIds)];
  if (!ids.length || ids.length > MAX_BOOKS_PER_TAGGING)
    throw new AppError("library/invalid-metadata", `Tag 1 to ${MAX_BOOKS_PER_TAGGING} books at a time`);
  const add = uniqueTags(change.add ?? []);
  const remove = uniqueTags(change.remove ?? []).filter((name) => !add.some((added) => tagKey(added) === tagKey(name)));
  if (!add.length && !remove.length) return;
  const drafts: DomainEventDraft[] = [];
  for (const bookId of ids) {
    const book = await requireBook(bookId);
    const kept = new Set((book.tags ?? []).map(tagKey));
    for (const name of remove) kept.delete(tagKey(name));
    for (const name of add) kept.add(tagKey(name));
    if (kept.size > TAGS_PER_BOOK)
      throw new AppError("library/too-many-tags", `A book carries at most ${TAGS_PER_BOOK} tags`);
    drafts.push({
      type: "book.tagsChanged",
      payload: { bookId, ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) },
      origin,
    });
  }
  await commitDomainEvents(...drafts);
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
  const book = await requireBook(bookId);
  const checked = checkedRating(rating);
  if ((book.rating ?? null) === checked) return;
  await commitDomainEvents({ type: "book.rated", payload: { bookId, rating: checked }, origin });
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
