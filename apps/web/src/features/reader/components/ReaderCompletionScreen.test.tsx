/**
 * The end of a book as the desktop app runs it: `ReaderCompletionScreen`
 * with its marks read (`useBookMarks`) and the finished toggle, the reading
 * domain's `setFinished` command and its event commit, with only the native
 * store answered (`annotations_list`, `library_get_book`, `commit_events`).
 * The harness holds the finished state the way `FoliateReaderView` does
 * (`useFinishedToggle`, for the reading session it is given).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import type { LibraryBook, LibraryBookRow } from "@/features/library/lib/library-types";
import { useFinishedToggle } from "../hooks/useFinishedToggle";
import { ReaderCompletionScreen } from "./ReaderCompletionScreen";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // A library change reloads the app's reading time (state/ui.ts).
  app.native.answer("reading_time_load", { totals: [], daily: [], hourly: [] });
});
afterEach(() => app.cleanup());

/** The book's row as the store answers it (`library_get_book`). */
const row = (id: string, title: string, readingStatus: LibraryBookRow["readingStatus"]): LibraryBookRow =>
  libraryBookRow(id, {
    title,
    author: "Frank Herbert",
    fileSize: 1,
    createdAt: "2026-12-20",
    updatedAt: "2026-12-20",
    progressPercent: 100,
    readingStatus,
  });
/** The book as the reader holds it: the store's row with its cover resolved. */
const book = (id: string, title: string, readingStatus: LibraryBook["readingStatus"]): LibraryBook => ({
  ...row(id, title, readingStatus),
  coverUrl: null,
});
const duneRow = row("book-dune", "Dune", "reading");
const dune = book("book-dune", "Dune", "reading");

function CompletionHarness({ book, sessionId = "session-1" }: { book: LibraryBook; sessionId?: string }) {
  const { finished, toggle } = useFinishedToggle(book, sessionId);
  return (
    <ReaderCompletionScreen
      book={book}
      theme="light"
      visible
      shellVisible={false}
      finished={finished}
      onToggleFinished={toggle}
      onRevisit={() => {}}
      onTapPage={() => {}}
      lookBackAsked={false}
      onLookBackAsked={() => {}}
      onDismiss={() => {}}
    />
  );
}

/** Every commit waits until the test settles it. */
function heldCommits() {
  const held: Array<{ resolve: (value: unknown) => void; reject: (error: unknown) => void }> = [];
  app.native.answer("commit_events", () => new Promise((resolve, reject) => held.push({ resolve, reject })));
  return held;
}

function committed() {
  const commits = app.native.callsTo("commit_events") as Array<{ events: Array<{ type: string; payload: unknown }> }>;
  return commits.flatMap((commit) => commit.events.map((event) => [event.type, event.payload]));
}

test("two quick toggles the store both refuses leave the book as the store has it, and each says why", async () => {
  app.native.answer("annotations_list", []);
  app.native.answer("library_get_book", duneRow);
  const held = heldCommits();
  await app.render(<CompletionHarness book={dune} />);

  await app.user.click(await app.screen.findByRole("button", { name: "Mark as finished" }));
  await app.user.click(app.screen.getByRole("button", { name: "Finished" }));
  // One write of the book at a time: the second waits for the first.
  await eventually(() => expect(held).toHaveLength(1));

  // The first refusal arrives, then the second.
  held[0]!.reject({ code: "db/locked", message: "database is locked" });
  await eventually(() => expect(app.screen.getAllByRole("status")).toHaveLength(1));
  await eventually(() => expect(held).toHaveLength(2));
  held[1]!.reject({ code: "db/locked", message: "database is locked" });

  await eventually(() => expect(app.screen.getAllByRole("status")).toHaveLength(2));
  expect(committed()).toEqual([
    ["book.finished", { bookId: dune.id, finished: true }],
    ["book.finished", { bookId: dune.id, finished: false }],
  ]);
  // Neither change was kept: the book is not finished, and the toggle says so.
  expect(app.screen.getByRole("button", { name: "Mark as finished" })).toBeDefined();
  for (const toast of app.screen.getAllByRole("status")) {
    expect(toast.textContent).toContain("Couldn't save the finished state");
    expect(toast.textContent).not.toContain("database is locked");
  }
});

test("each reading starts from the book's own record, not from the book the reader held before", async () => {
  app.native.answer("annotations_list", []);
  app.native.answer("library_get_book", duneRow);
  app.native.answer("commit_events", { appended: 1, applied: 1 });
  await app.render(<CompletionHarness book={dune} sessionId="session-1" />);
  await app.user.click(await app.screen.findByRole("button", { name: "Mark as finished" }));
  await eventually(() => expect(committed()).toHaveLength(1));
  expect(app.screen.getByRole("button", { name: "Finished" })).toBeDefined();

  // The reader moves on to a book it has not finished, in a new reading.
  await app.render(<CompletionHarness book={book("book-messiah", "Dune Messiah", "reading")} sessionId="session-2" />);
  expect(await app.screen.findByRole("button", { name: "Mark as finished" })).toBeDefined();

  // And to one finished before, which says so from the start.
  await app.render(
    <CompletionHarness book={book("book-children", "Children of Dune", "finished")} sessionId="session-3" />,
  );
  expect(await app.screen.findByRole("button", { name: "Finished" })).toBeDefined();
});

test("a toggle the store keeps stays, and the last page tells the reader nothing went wrong", async () => {
  app.native.answer("annotations_list", []);
  app.native.answer("library_get_book", duneRow);
  app.native.answer("commit_events", { appended: 1, applied: 1 });
  await app.render(<CompletionHarness book={dune} />);

  await app.user.click(await app.screen.findByRole("button", { name: "Mark as finished" }));

  await eventually(() => expect(committed()).toEqual([["book.finished", { bookId: dune.id, finished: true }]]));
  expect(app.screen.getByRole("button", { name: "Finished" })).toBeDefined();
  expect(app.screen.queryByRole("status")).toBeNull();
});

test("marking a book finished that is no longer in the library commits nothing, goes back and says so", async () => {
  app.native.answer("annotations_list", []);
  // Removed (here, or on another device) while it was being read.
  app.native.answer("library_get_book", null);
  await app.render(<CompletionHarness book={dune} />);

  await app.user.click(await app.screen.findByRole("button", { name: "Mark as finished" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn't save the finished state");
  expect(toast.textContent).toContain("This book is no longer in the library.");
  expect(app.native.callsTo("commit_events")).toEqual([]);
  expect(app.screen.getByRole("button", { name: "Mark as finished" })).toBeDefined();
});
