import { afterEach, beforeEach, expect, test } from "bun:test";
import { ERR_DB_LOCKED, ERR_LIBRARY_BOOK_STORAGE_FULL, ERR_LIBRARY_BOOK_STORAGE_INVALID } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { act } from "react";
import { BOOK_STORAGE_CHANGED, type BookStorage } from "@/platform/book-storage";
import { BookStorageRow } from "./BookStorageRow";
import { bookStorage } from "./book-storage.fixtures";

const GB = 1024 ** 3;
const FOLDER = "/Volumes/Books/ReadAware Books";
const library = bookStorage({ books: 1840, bytes: 42 * GB });
const chosen = bookStorage({ folder: FOLDER, books: 1840, bytes: 42 * GB });
const underWay = { ...chosen.location, waitingBooks: 1200, waitingBytes: 21 * GB };

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

const button = (name: string) => app.screen.findByRole("button", { name });

test("a chosen folder shows at once, and the books' way there as it goes on", async () => {
  app.native.answer("book_storage_read", library);
  await app.render(<BookStorageRow />);
  expect(await app.screen.findByText("Kept in the ReadAware data folder.")).toBeDefined();
  expect(app.screen.getByText("1,840 books, 42 GB")).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Use the data folder" })).toBeNull();

  app.native.answer("book_storage_choose", bookStorage(underWay, { moving: true, copiedBytes: GB }));
  await app.user.click(await button("Change…"));
  expect(await app.screen.findByText(FOLDER)).toBeDefined();
  expect(app.native.callsTo("book_storage_choose")).toEqual([
    { title: "Choose where ReadAware keeps your book files" },
  ]);
  const progress = app.screen.getByRole("progressbar", { name: "Moving books: 1,200 left, 20 GB" });
  expect(Number(progress.getAttribute("aria-valuenow")) / Number(progress.getAttribute("aria-valuemax"))).toBeCloseTo(
    22 / 42,
  );

  app.native.answer("book_storage_read", chosen);
  await app.emit(BOOK_STORAGE_CHANGED);
  expect(await app.screen.findByText("1,840 books, 42 GB")).toBeDefined();
  expect(app.screen.queryByRole("progressbar")).toBeNull();
});

test("a move that is over before the choice is answered is shown as over", async () => {
  app.native.answer("book_storage_read", library);
  await app.render(<BookStorageRow />);
  const choice = Promise.withResolvers<BookStorage>();
  app.native.answer("book_storage_choose", () => choice.promise);
  await app.user.click(await button("Change…"));
  app.native.answer("book_storage_read", chosen);
  await app.emit(BOOK_STORAGE_CHANGED);
  // Put together while the books were moving, and here only after the news that they have.
  await act(async () => choice.resolve(bookStorage(underWay, { moving: true })));
  expect(await app.screen.findByText(FOLDER)).toBeDefined();
  expect(app.screen.queryByRole("progressbar")).toBeNull();
});

test("closing the folder dialog changes nothing; a folder that cannot be used says so", async () => {
  app.native.answer("book_storage_read", library).answer("book_storage_choose", null);
  await app.render(<BookStorageRow />);
  await app.user.click(await button("Change…"));
  expect(app.screen.getByText("Kept in the ReadAware data folder.")).toBeDefined();

  app.native.fail("book_storage_choose", ERR_LIBRARY_BOOK_STORAGE_INVALID, "PRIVATE /Volumes/x");
  await app.user.click(await button("Change…"));
  expect(await app.screen.findByText("Books can't be kept in this folder. Choose another one.")).toBeDefined();
  expect(app.screen.queryByText(/PRIVATE/)).toBeNull();
  expect(app.screen.getByText("Kept in the ReadAware data folder.")).toBeDefined();
});

test("a move can be paused and resumed, and one that stopped says why and is tried again", async () => {
  app.native
    .answer("book_storage_read", bookStorage(underWay, { moving: true }))
    .answer("book_storage_pause", ({ paused }: { paused: boolean }) =>
      paused ? bookStorage({ ...underWay, paused }) : bookStorage(underWay, { problem: ERR_LIBRARY_BOOK_STORAGE_FULL }),
    );
  await app.render(<BookStorageRow />);
  await app.user.click(await button("Pause"));
  expect(app.screen.getByRole("progressbar", { name: "Move paused: 1,200 books left, 21 GB" })).toBeDefined();
  await app.user.click(await button("Resume"));
  expect(await app.screen.findByText(/There isn't enough free space there/)).toBeDefined();
  await app.user.click(await button("Try again"));
  expect(app.native.callsTo("book_storage_pause")).toEqual([{ paused: true }, { paused: false }, { paused: false }]);
});

test("books on a drive that is away are given up only after the reader confirms", async () => {
  app.native
    .answer(
      "book_storage_read",
      bookStorage({ ...chosen.location, reachable: false, unreachableBooks: 1, unreachableFolder: FOLDER }),
    )
    .answer("book_storage_give_up", bookStorage({ folder: FOLDER, reachable: false }));
  await app.render(<BookStorageRow />);
  expect(await app.screen.findByText(`1 book is in ${FOLDER}`, { exact: false })).toBeDefined();
  // Nothing to show in the file manager while the drive is away.
  expect(app.screen.queryByRole("button", { name: "Reveal" })).toBeNull();
  await app.user.click(await button("Stop looking for them"));
  const dialog = app.screen.getByRole("dialog", { name: "Stop looking for these files?" });
  expect(app.native.callsTo("book_storage_give_up")).toHaveLength(0);
  await app.user.click(app.within(dialog).getByRole("button", { name: "Stop looking for them" }));
  expect(app.native.callsTo("book_storage_give_up")).toHaveLength(1);
  // The folder is still away: no book can be added until it is back.
  expect(await app.screen.findByText(/The folder your books are kept in can't be reached/)).toBeDefined();
});

test("a location that cannot be read is an error with a retry, not the data folder", async () => {
  app.native.fail("book_storage_read", ERR_DB_LOCKED);
  await app.render(<BookStorageRow />);
  const retry = await button("Try again");
  expect(app.screen.queryByText("Kept in the ReadAware data folder.")).toBeNull();
  app.native.answer("book_storage_read", chosen);
  await app.user.click(retry);
  expect(await app.screen.findByText(FOLDER)).toBeDefined();
});
