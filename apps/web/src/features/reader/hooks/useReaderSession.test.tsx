import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, TEST_DEVICE, type AppDom } from "@tests/helpers/app-dom";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import type { LibraryBook } from "@/features/library";
import { useReaderSession } from "./useReaderSession";

/**
 * Leaving a book, while what was read in it is still being saved. The books
 * are not on this device, so no reading engine takes part.
 */
let app: AppDom;
let session: ReturnType<typeof useReaderSession>;
let reported: unknown[];
/** Lets the store answer what the close of a book waits for. */
let saved: () => void;

const book = (id: string): LibraryBook => ({ ...libraryBookRow(id, { fileLocal: false }), coverUrl: null });
const dune = book("book-dune");
const emma = book("book-emma");

const ignore = () => undefined;
const report = (error: unknown) => {
  reported.push(error);
};

function Reader() {
  session = useReaderSession({ applyOptimisticProgress: ignore, replaceBookInState: ignore, reportError: report });
  return <p>{session.selectedBook?.id ?? "The shelf"}</p>;
}

beforeEach(async () => {
  reported = [];
  app = await installAppDom();
  const saving = new Promise<void>((resolve) => {
    saved = resolve;
  });
  app.native
    .answer("local_device_get", TEST_DEVICE)
    .answer("library_get_book", ({ id }: { id: string }) => libraryBookRow(id, { fileLocal: false }))
    // Signed out: a file that is not here cannot be fetched.
    .answer("sync_profile_get", {
      syncEnabled: false,
      remoteAccountId: null,
      encryptionKeyRef: null,
      lastPushAt: null,
      lastPullAt: null,
    })
    .answer("book_archive_open", null)
    .answer("get_blob_info", null)
    .answer("reading_sessions_pending", async () => {
      await saving;
      return [];
    });
  await app.render(<Reader />);
});
afterEach(() => app.cleanup());

test("a book opened while the last one is still being saved is simply open", async () => {
  await act(async () => session.openReader(dune));
  let closed!: Promise<string>;
  await act(async () => {
    closed = session.closeReader().then(
      () => "closed",
      (error: { code: string }) => error.code,
    );
  });
  await act(async () => session.openReader(emma));
  await act(async () => {
    saved();
    // Whoever asked for the close learns that another book took its place.
    expect(await closed).toBe("reader/superseded");
  });

  expect(app.screen.getByText("book-emma")).toBeDefined();
  // Nothing failed for the reader, so nothing is said.
  expect(reported).toEqual([]);
});

test("reading the store could not save is reported when the book is left", async () => {
  app.native.fail("reading_sessions_pending", "db/locked", "database is locked");
  await act(async () => session.openReader(dune));
  await act(async () => {
    await expect(session.closeReader()).rejects.toMatchObject({ code: "db/locked" });
  });

  expect(app.screen.getByText("The shelf")).toBeDefined();
  expect(reported).toMatchObject([{ code: "db/locked" }]);
});
