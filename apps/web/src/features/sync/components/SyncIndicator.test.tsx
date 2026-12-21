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
import { libraryBookRow } from "@tests/fixtures/native-rows";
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

/** The shelf row the store answers for a book. */
const row = (id: string, title: string) =>
  libraryBookRow(id, { title, author: "", fileSize: 1, createdAt: "2026-12-20", updatedAt: "2026-12-20" });
/** The same book as the library holds it, with its cover resolved. */
/** What `sync_outbox_counts` answers. */
type OutboxCounts = { events: number; blobs: number; unverifiedEvents: number; unverifiedBlobs: number };

const book = (id: string, title: string): LibraryBook => ({ ...row(id, title), coverUrl: null });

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
  app.native.answer("sync_outbox_counts", { events: 0, blobs: 1, unverifiedEvents: 0, unverifiedBlobs: 0 });
  await app.user.click(await uploading("book-dune"));
  await eventually(() => expect(app.screen.getByText(/Transferring files/)).toBeDefined());
  expect(app.screen.queryByText(/Dune/)).toBeNull();

  // The shelf is read; the next cycle moves the same book.
  app.native.answer("library_load", [row("book-dune", "Dune")]);
  getDefaultStore().set(libraryBooksAtom, [book("book-dune", "Dune")]);
  await sync.completeCycle();
  await uploading("book-dune");

  expect(await app.screen.findByText("Uploading “Dune”")).toBeDefined();
});

test("a book that arrives on the shelf during its upload is named while it moves", async () => {
  app.native.answer("library_load", []);
  app.native.answer("sync_outbox_counts", { events: 0, blobs: 1, unverifiedEvents: 0, unverifiedBlobs: 0 });
  await app.user.click(await uploading("book-sea"));
  await eventually(() => expect(app.screen.getByText(/Transferring files/)).toBeDefined());

  getDefaultStore().set(libraryBooksAtom, [book("book-sea", "The Sea")]);

  expect(await app.screen.findByText("Uploading “The Sea”")).toBeDefined();
});

test("the popover opened again shows no counts from its last opening while the store is read again", async () => {
  app.native.answer("library_load", []);
  app.native.answer("sync_outbox_counts", { events: 3, blobs: 1, unverifiedEvents: 0, unverifiedBlobs: 0 });
  const chip = await uploading("book-dune");
  await app.user.click(chip);
  await app.screen.findByText("Waiting to send: 3 changes, 1 files");
  await app.user.click(chip);
  await eventually(() => expect(app.screen.queryByText(/Waiting to send/)).toBeNull());

  // The outbox drained meanwhile; this read is still on its way.
  const read = Promise.withResolvers<OutboxCounts>();
  app.native.answer("sync_outbox_counts", () => read.promise);
  await app.user.click(chip);
  await app.screen.findByText(/Transferring files/);

  expect(app.screen.queryByText(/Waiting to send/)).toBeNull();
  read.resolve({ events: 0, blobs: 0, unverifiedEvents: 0, unverifiedBlobs: 0 });
  await eventually(() => expect(app.screen.queryByText(/Waiting to send/)).toBeNull());
});

test("a slow count overtaken by a later one never replaces it", async () => {
  app.native.answer("library_load", []);
  const slow = Promise.withResolvers<OutboxCounts>();
  app.native.answer("sync_outbox_counts", () => slow.promise);
  await app.user.click(await uploading("book-dune"));

  // While the cycle runs the popover polls; the next poll answers first.
  app.native.answer("sync_outbox_counts", { events: 1, blobs: 0, unverifiedEvents: 0, unverifiedBlobs: 0 });
  await app.screen.findByText("Waiting to send: 1 changes, 0 files", undefined, { timeout: 3_000 });
  slow.resolve({ events: 40, blobs: 2, unverifiedEvents: 0, unverifiedBlobs: 0 });
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(app.screen.queryByText("Waiting to send: 40 changes, 2 files")).toBeNull();
  expect(app.screen.getByText("Waiting to send: 1 changes, 0 files")).toBeDefined();
});
