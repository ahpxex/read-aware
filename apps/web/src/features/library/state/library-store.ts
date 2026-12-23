import { atom, type getDefaultStore } from "jotai";
import { causalActor, stampEventCause, type DomainActor } from "@/platform/domain-actor";
import type { Collection, LibraryBook } from "../lib/library-types";

/**
 * The shelf's in-memory projection — ONE list of books, ONE list of
 * collections, shared by every surface that paints them (shelf, command
 * palette, stats, reader chrome). Writers are the library hooks: the loader
 * (full reload / single-row refresh), the importer (placeholders and landed
 * books), and the commands (optimistic edits with rollback).
 *
 * Pure updaters live beside the atoms so hooks stay thin and the list
 * semantics (upsert keeps position, insert goes to the front) are testable.
 */

/** Host-only provenance travels with each projection, outside its JSON data. */
function libraryProjection<T>() {
  const state = atom<T[]>(stampEventCause([], "system"));
  return atom(
    (get) => get(state),
    (get, set, update: T[] | ((current: T[]) => T[]), origin: DomainActor = "user") => {
      const current = get(state);
      const next = typeof update === "function" ? update(current) : update;
      if (next !== current) set(state, stampEventCause([...next], causalActor(origin)));
    },
  );
}
export const libraryBooksAtom = libraryProjection<LibraryBook>();
export const libraryCollectionsAtom = libraryProjection<Collection>();
/** The shelf holds a read of the store: true from the first load that succeeded. */
export const libraryReadyAtom = atom(false);
/**
 * Why the shelf has nothing to show: the store could not be read, and no read
 * has succeeded since. Null once one does. A failed reload of a shelf already
 * read keeps that shelf and is reported where it happened instead.
 */
export const libraryLoadFailureAtom = atom<{ error: unknown } | null>(null);

/**
 * Resolves true once the shelf holds a read of the store, or false when the
 * store could not be read and nothing has been read since (or `signal`
 * aborts), whichever comes first. For work that compares against the shelf,
 * such as an import's duplicate check, and must not run on a shelf not read.
 */
export function whenLibraryRead(store: ReturnType<typeof getDefaultStore>, signal?: AbortSignal): Promise<boolean> {
  const outcome = (): boolean | null =>
    store.get(libraryReadyAtom) ? true : store.get(libraryLoadFailureAtom) || signal?.aborted ? false : null;
  const now = outcome();
  if (now !== null) return Promise.resolve(now);
  return new Promise((resolve) => {
    const check = () => {
      const read = outcome();
      if (read === null) return;
      stopReady();
      stopFailure();
      signal?.removeEventListener("abort", check);
      resolve(read);
    };
    const stopReady = store.sub(libraryReadyAtom, check);
    const stopFailure = store.sub(libraryLoadFailureAtom, check);
    signal?.addEventListener("abort", check);
  });
}

/**
 * Imports whose file is still being copied: full shelf records (final id,
 * file-name title) so the shelf sorts them into the slot the committed book
 * will occupy. Removed the moment the import lands or fails.
 */
export const pendingImportsAtom = atom<LibraryBook[]>([]);
/** Sources still in the import pipeline (header disabled state, empty-shelf gate). */
export const importingCountAtom = atom(0);

/** Replace a book in place, or add it to the front when it is new. */
export function upsertBook(books: LibraryBook[], next: LibraryBook): LibraryBook[] {
  return books.some((book) => book.id === next.id)
    ? books.map((book) => (book.id === next.id ? next : book))
    : [next, ...books];
}

/** Several books read again: each takes its place, the new ones go to the front. */
export function upsertBooks(books: LibraryBook[], next: readonly LibraryBook[]): LibraryBook[] {
  if (next.length === 0) return books;
  const fresh = new Map(next.map((book) => [book.id, book]));
  const kept = books.map((book) => {
    const replacement = fresh.get(book.id);
    fresh.delete(book.id);
    return replacement ?? book;
  });
  return [...fresh.values(), ...kept];
}

export function patchBook(
  books: LibraryBook[],
  bookId: string,
  patch: Partial<LibraryBook> | ((book: LibraryBook) => LibraryBook),
): LibraryBook[] {
  return books.map((book) =>
    book.id === bookId ? (typeof patch === "function" ? patch(book) : { ...book, ...patch }) : book,
  );
}

export function patchBooks(
  books: LibraryBook[],
  bookIds: Iterable<string>,
  patch: Partial<LibraryBook>,
): LibraryBook[] {
  const ids = new Set(bookIds);
  return books.map((book) => (ids.has(book.id) ? { ...book, ...patch } : book));
}

export function removeBooks(books: LibraryBook[], bookIds: Iterable<string>): LibraryBook[] {
  const ids = new Set(bookIds);
  return books.filter((book) => !ids.has(book.id));
}

export function sortCollections(list: Collection[]): Collection[] {
  return [...list].sort((a, b) => a.name.localeCompare(b.name));
}
