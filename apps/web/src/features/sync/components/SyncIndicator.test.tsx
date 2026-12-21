/**
 * The header's sync chip as the desktop app runs it: the indicator, its
 * popover and the backlog it reads from the store (`sync_outbox_counts`),
 * over the scheduler's status as a running cycle publishes it
 * (`driveSyncStatus`). The shelf the moving book's title comes from is the
 * library's own projection, which the app keeps loaded.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { driveSyncStatus, type SyncStatusDriver } from "@tests/helpers/sync-status";
import { libraryBooksAtom, type LibraryBook } from "@/features/library";
import { uploadingBook } from "./sync.fixtures";
import { SyncIndicator } from "./SyncIndicator";

let app: AppDom;
let sync: SyncStatusDriver;
beforeEach(async () => {
  app = await installAppDom();
  // A desktop window, not a phone: the chip's label is shown beside its mark.
  Object.defineProperty(app.window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  sync = driveSyncStatus({ state: "idle" });
  getDefaultStore().set(libraryBooksAtom, []);
  await app.render(<SyncIndicator />);
});
afterEach(async () => {
  await app.cleanup();
  sync.restore();
  getDefaultStore().set(libraryBooksAtom, []);
});

const book = (id: string, title: string): LibraryBook => ({
  id,
  title,
  author: "",
  format: "epub",
  fileName: `${id}.epub`,
  mimeType: "application/epub+zip",
  fileSize: 1,
  coverStatus: "none",
  coverBlobKey: null,
  coverLocal: false,
  coverVersion: null,
  fileLocal: true,
  annotationCount: 0,
  createdAt: "2026-12-20",
  updatedAt: "2026-12-20",
  lastOpenedAt: null,
  progressPercent: 0,
  readingStatus: "unread",
  progress: null,
  progressObservedAt: null,
  progressObservedCounter: null,
  coverUrl: null,
});

/** A cycle uploading `bookId`'s file, long enough for the chip to show. */
async function uploading(bookId: string) {
  await sync.publish({
    state: "syncing",
    cycleTotals: uploadingBook.cycleTotals,
    progress: { ...uploadingBook.progress!, blobKey: `bookfile:${bookId}`, blobPartsTotal: 0 },
  });
  return app.screen.findByRole("button", { name: /Uploading/ }, { timeout: 2_000 });
}

test("a book the shelf did not hold when its file first moved is named once the shelf has it", async () => {
  // The shelf could not be read yet: nothing names the book.
  app.native.fail("library_load", "db/locked", "database is locked");
  app.native.answer("sync_outbox_counts", { events: 0, blobs: 1 });
  await app.user.click(await uploading("book-dune"));
  await eventually(() => expect(app.screen.getByText(/Transferring files/)).toBeDefined());
  expect(app.screen.queryByText(/Dune/)).toBeNull();

  // The shelf is read; the next cycle moves the same book.
  app.native.answer("library_load", [book("book-dune", "Dune")]);
  getDefaultStore().set(libraryBooksAtom, [book("book-dune", "Dune")]);
  await sync.completeCycle();
  await uploading("book-dune");

  expect(await app.screen.findByText("Uploading “Dune”")).toBeDefined();
});

test("a book that arrives on the shelf during its upload is named while it moves", async () => {
  app.native.answer("library_load", []);
  app.native.answer("sync_outbox_counts", { events: 0, blobs: 1 });
  await app.user.click(await uploading("book-sea"));
  await eventually(() => expect(app.screen.getByText(/Transferring files/)).toBeDefined());

  getDefaultStore().set(libraryBooksAtom, [book("book-sea", "The Sea")]);

  expect(await app.screen.findByText("Uploading “The Sea”")).toBeDefined();
});
