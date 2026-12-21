/**
 * A chat book card opening its book as the desktop app wires it: the card
 * (`BookReferenceCard`) dispatches the request, `useOpenBookRequestHandler`
 * finds the book on the shelf the library controller reads, and opens it.
 * Only the native store answers (`library_load`, `library_list_collections`).
 * The harness opens a book by naming it, where `App` opens the reader.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act, useState } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { libraryBooksAtom, type LibraryBook, type LibraryBookRow } from "@/features/library";
// The shelf as `App` reads it: the controller and its readiness are not part of the library's public surface.
import { useLibraryController } from "@/features/library/hooks/useLibraryController";
import {
  libraryCollectionsAtom,
  libraryLoadFailureAtom,
  libraryReadyAtom,
} from "@/features/library/state/library-store";
import { BookReferenceCard } from "../components/references/BookReferenceCard";
import { openBookRequestAtom } from "../state/chat-intent";
import { useOpenBookRequestHandler } from "./useOpenBookRequest";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // The shelf and the last request are the app's module state: each test starts from neither.
  const store = getDefaultStore();
  store.set(libraryBooksAtom, [], "system");
  store.set(libraryCollectionsAtom, [], "system");
  store.set(libraryReadyAtom, false);
  store.set(libraryLoadFailureAtom, null);
  store.set(openBookRequestAtom, null);
});
afterEach(() => app.cleanup());

const walden: LibraryBookRow = {
  id: "walden",
  title: "Walden",
  author: "Henry David Thoreau",
  format: "epub",
  fileName: "walden.epub",
  mimeType: "application/epub+zip",
  fileSize: 1024,
  metadataStatus: "settled",
  coverStatus: "none",
  coverBlobKey: null,
  coverLocal: false,
  coverVersion: null,
  shownCover: null,
  fileLocal: true,
  annotationCount: 0,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  lastOpenedAt: null,
  progressPercent: 0,
  readingStatus: "unread",
  progress: null,
};

/** A reply's card for Walden, over the shelf as `App` reads it. */
function ChatWithShelf() {
  const library = useLibraryController();
  const [reading, setReading] = useState<string | null>(null);
  const open = (book: LibraryBook) => setReading(book.title);
  useOpenBookRequestHandler({
    books: library.books,
    openBook: open,
    currentBookId: null,
    ready: library.libraryReady,
    loadFailure: library.loadFailure,
  });
  const book = library.libraryReady ? library.books.find((entry) => entry.id === "walden") : null;
  return (
    <>
      <BookReferenceCard reference={{ bookId: "walden", title: "Walden" }} book={book} />
      {reading && <p>{`Reading ${reading}`}</p>}
    </>
  );
}

test("a book card clicked while the shelf is still being read opens the book once it is read", async () => {
  let answerRead!: (rows: LibraryBookRow[]) => void;
  app.native.answer("library_load", () => new Promise<LibraryBookRow[]>((resolve) => (answerRead = resolve)));
  app.native.answer("library_list_collections", []);
  // Every full read asks which books still owe the file metadata extraction (book-enrichment.ts).
  app.native.answer("library_books_needing_extraction", []);
  await app.render(<ChatWithShelf />);
  await eventually(() => expect(app.native.callsTo("library_load")).toHaveLength(1));

  // The card shows from the reply's snapshot while the shelf loads.
  await app.user.click(app.screen.getByRole("button", { name: "Open Walden" }));
  expect(app.screen.queryByText("Reading Walden")).toBeNull();

  await act(async () => answerRead([walden]));

  expect(await app.screen.findByText("Reading Walden")).toBeDefined();
});

test("a book card clicked on a shelf already read opens the book at once", async () => {
  app.native.answer("library_load", [walden]);
  app.native.answer("library_list_collections", []);
  app.native.answer("library_books_needing_extraction", []);
  await app.render(<ChatWithShelf />);
  await eventually(() => expect(getDefaultStore().get(libraryReadyAtom)).toBe(true));

  await app.user.click(app.screen.getByRole("button", { name: "Open Walden" }));

  expect(await app.screen.findByText("Reading Walden")).toBeDefined();
});

test("a book card clicked on a shelf that could not be read says why instead of doing nothing", async () => {
  app.native.fail("library_load", "db/locked", "database is locked");
  app.native.answer("library_list_collections", []);
  await app.render(<ChatWithShelf />);
  await eventually(() => expect(getDefaultStore().get(libraryLoadFailureAtom)).not.toBeNull());

  await app.user.click(app.screen.getByRole("button", { name: "Open Walden" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn't open the book");
  expect(toast.textContent).toContain("The local database is busy. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expect(app.screen.queryByText("Reading Walden")).toBeNull();
});
