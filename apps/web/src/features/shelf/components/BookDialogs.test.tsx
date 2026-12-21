/**
 * A book's details dialog as the desktop app runs it: `BookDetailsDialog`
 * with its metadata (`useBookMetadata`), marks (`useBookDetailsMarks` over the
 * annotation observation) and cover controls, the library domain's metadata
 * reads and commands and their event commit. Only the native store answers
 * (`library_get_book_metadata`, `library_list_tags`, `annotations_list`,
 * `library_get_book`, `commit_events`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { AppError, ERR_DB_LOCKED, type BookMetadataRecord, type TagSummary } from "@read-aware/core";
import { wait } from "@read-aware/ui/testing";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import type { LibraryBook, LibraryBookRow } from "@/features/library";
import { readingStatsAtom, readingStatsLoadFailureAtom } from "@/state/ui";
import { BookDetailsDialog } from "./BookDialogs";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // The app's reading time, read: none for this book.
  getDefaultStore().set(readingStatsAtom, {});
  getDefaultStore().set(readingStatsLoadFailureAtom, null);
});
afterEach(() => app.cleanup());

const row: LibraryBookRow = {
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
const walden: LibraryBook = { ...row, coverUrl: null };

function metadata(publisher: string, patch: Partial<BookMetadataRecord> = {}): BookMetadataRecord {
  return {
    bookId: "walden",
    fields: [{ field: "publisher", value: publisher, source: "file", candidates: [] }],
    tags: [],
    rating: null,
    extractedVersion: 1,
    ...patch,
  };
}

/** The store's view of the book: its metadata and the shelf's tags, read again on every library change. */
function storeBook(record: BookMetadataRecord, tags: TagSummary[] = []) {
  const state = { record, tags };
  app.native.answer("library_get_book_metadata", () => state.record);
  app.native.answer("library_list_tags", () => state.tags);
  app.native.answer("library_get_book", row);
  // The details observe the book's highlights and notes; it has none.
  app.native.answer("annotations_list", []);
  return state;
}

function committed() {
  const commits = app.native.callsTo("commit_events") as Array<{ events: Array<{ type: string; payload: unknown }> }>;
  return commits.flatMap((commit) => commit.events.map((event) => [event.type, event.payload]));
}

test("an edit the store refuses keeps the form open with what was typed, and says why", async () => {
  storeBook(metadata("Ticknor and Fields"));
  await app.render(<BookDetailsDialog book={walden} open onClose={() => {}} onUpdateMetadata={() => {}} />);
  await app.screen.findByText(/Ticknor and Fields/);
  await app.user.click(app.screen.getByRole("button", { name: "Edit" }));
  const publisher = app.screen.getByRole("textbox", { name: "Publisher" });
  await app.user.clear(publisher);
  await app.user.type(publisher, "Princeton University Press");
  app.native.fail("commit_events", "db/locked", "database is locked");

  await app.user.click(app.screen.getByRole("button", { name: "Save" }));

  const toast = await app.screen.findByRole("status");
  expect(committed()).toEqual([
    ["book.metadataEdited", { bookId: "walden", fields: { publisher: "Princeton University Press" } }],
  ]);
  expect(toast.textContent).toContain("Couldn't save the book information");
  expect(toast.textContent).toContain("The local database is busy. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  // Nothing was saved, so the edit is still there to save again.
  expect((app.screen.getByRole("textbox", { name: "Publisher" }) as HTMLInputElement).value).toBe(
    "Princeton University Press",
  );
  expect(app.screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(false);
});

test("a saved edit commits only what changed, closes the form and shows the store's record", async () => {
  const store = storeBook(metadata("Ticknor and Fields"));
  await app.render(<BookDetailsDialog book={walden} open onClose={() => {}} onUpdateMetadata={() => {}} />);
  await app.screen.findByText(/Ticknor and Fields/);
  await app.user.click(app.screen.getByRole("button", { name: "Edit" }));
  const publisher = app.screen.getByRole("textbox", { name: "Publisher" });
  await app.user.clear(publisher);
  await app.user.type(publisher, "Princeton University Press");
  app.native.answer("commit_events", () => {
    store.record = metadata("Princeton University Press", {
      fields: [{ field: "publisher", value: "Princeton University Press", source: "user", candidates: [] }],
    });
    return { appended: 1, applied: 1 };
  });
  // Every library change also reloads the app's reading time (state/ui.ts).
  app.native.answer("reading_time_load", { totals: [], daily: [], hourly: [] });

  await app.user.click(app.screen.getByRole("button", { name: "Save" }));

  await app.screen.findByText(/Princeton University Press/);
  expect(committed()).toEqual([
    ["book.metadataEdited", { bookId: "walden", fields: { publisher: "Princeton University Press" } }],
  ]);
  expect(app.screen.queryByRole("textbox", { name: "Publisher" })).toBeNull();
  expect(app.screen.queryByRole("status")).toBeNull();
});

test("opening the details reads the book's information once", async () => {
  storeBook(metadata("Ticknor and Fields"));
  await app.render(<BookDetailsDialog book={walden} open onClose={() => {}} onUpdateMetadata={() => {}} />);
  await app.screen.findByText(/Ticknor and Fields/);
  await wait(0);

  expect(app.native.callsTo("library_get_book_metadata")).toEqual([{ bookId: "walden" }]);
  expect(app.native.callsTo("library_list_tags")).toHaveLength(1);
});

test("a rating the store refuses goes back to the store's, and says why", async () => {
  storeBook(metadata("Ticknor and Fields", { rating: 3 }));
  await app.render(<BookDetailsDialog book={walden} open onClose={() => {}} onUpdateMetadata={() => {}} />);
  const rating = await app.screen.findByRole("slider", { name: "Your rating" });
  expect(rating.getAttribute("aria-valuenow")).toBe("3");
  app.native.fail("commit_events", "db/locked", "database is locked");

  rating.focus();
  await app.user.keyboard("{End}");

  const toast = await app.screen.findByRole("status");
  expect(committed()).toEqual([["book.rated", { bookId: "walden", rating: 5 }]]);
  expect(toast.textContent).toContain("Couldn't save the rating");
  expect(toast.textContent).toContain("The local database is busy. Try again in a moment.");
  // Read again, the stars are the store's: nothing was rated.
  await wait(0);
  expect(app.screen.getByRole("slider", { name: "Your rating" }).getAttribute("aria-valuenow")).toBe("3");
});

test("a refused rating goes back even when reading the book again fails too", async () => {
  storeBook(metadata("Ticknor and Fields", { rating: 3 }));
  await app.render(<BookDetailsDialog book={walden} open onClose={() => {}} onUpdateMetadata={() => {}} />);
  const rating = await app.screen.findByRole("slider", { name: "Your rating" });
  app.native.fail("commit_events", "db/locked", "database is locked");
  app.native.fail("library_get_book_metadata", "db/locked", "database is locked");

  rating.focus();
  await app.user.keyboard("{End}");

  await app.screen.findByRole("status");
  await wait(0);
  // Never five stars the store does not have.
  expect(app.screen.getByRole("slider", { name: "Your rating" }).getAttribute("aria-valuenow")).toBe("3");
});

test("book information the store cannot read is an error with a retry, and the retry shows it", async () => {
  storeBook(metadata("Ticknor and Fields"));
  app.native.fail("library_get_book_metadata", "db/locked", "database is locked");
  await app.render(<BookDetailsDialog book={walden} open onClose={() => {}} onUpdateMetadata={() => {}} />);

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("Couldn't read the book information");
  expect(alert.textContent).not.toContain("database is locked");

  storeBook(metadata("Ticknor and Fields"));
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  await app.screen.findByText(/Ticknor and Fields/);
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("the reading time is unknown, not zero, while the store could not read it", async () => {
  storeBook(metadata("Ticknor and Fields"));
  getDefaultStore().set(readingStatsLoadFailureAtom, {
    error: new AppError(ERR_DB_LOCKED, "database is locked", { retryable: true }),
  });
  await app.render(<BookDetailsDialog book={walden} open onClose={() => {}} onUpdateMetadata={() => {}} />);
  await app.screen.findByText(/Ticknor and Fields/);

  // The stat strip pairs a caption with its figure; the pair has no role of its own.
  expect(app.screen.getByText("Reading time").parentElement?.textContent).toBe("Reading time-");
});
