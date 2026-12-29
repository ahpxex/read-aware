/**
 * The end of a book as the desktop app runs it: the page itself with the
 * reader's marks, the finished state it declares (`useBookEnd`), the reading
 * domain's `setFinished` and its event, and the reading session that holds the
 * open book and the page it is on. Only the native store is answered; the
 * engine's part, saying that a turn found nothing left, is the test's
 * (`tests/runtime/reader-view/book-end.ts` has the real one).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { storeKeepsAnnotations, type StoredRow } from "@tests/helpers/annotation-store";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import type { LibraryBook, LibraryBookRow, ReaderProgress } from "@/features/library/lib/library-types";
import { useBookEnd } from "../hooks/useBookEnd";
import { useReaderSession } from "../hooks/useReaderSession";
import { BookEndPage } from "./BookEndPage";

const DUNE = { title: "Dune", author: "Frank Herbert", fileLocal: false, progressPercent: 98 } as const;
const row = (patch: Partial<LibraryBookRow> = {}) =>
  libraryBookRow("book-dune", { ...DUNE, readingStatus: "reading", ...patch });
const book = (patch: Partial<LibraryBookRow> = {}): LibraryBook => ({ ...row(patch), coverUrl: null });
const lastPage: ReaderProgress = {
  cfi: "epubcfi(/6/40)",
  href: "last.xhtml",
  currentLocation: 500,
  totalLocations: 500,
  progressPercent: 100,
};

const highlight = {
  id: "h1",
  type: "highlight",
  bookId: "book-dune",
  text: "Fear is the mind-killer.",
  cfiRange: "epubcfi(/6/4!/4/2,/1:0,/1:24)",
  chapterHref: "one.xhtml",
  color: "yellow",
  style: "highlight",
  createdAt: "2026-12-20T10:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
  revision: `ann1:${"0".repeat(63)}1`,
} as StoredRow;

let app: AppDom;
let session: ReturnType<typeof useReaderSession>;
let end: ReturnType<typeof useBookEnd>;
let opened: string[];

/** The part of the reader the page stands in, without the engine behind it. */
function Reader() {
  session = useReaderSession({
    applyOptimisticProgress: () => {},
    replaceBookInState: () => {},
    reportError: (error) => {
      throw error;
    },
  });
  end = useBookEnd(session.selectedBook, () => opened.push("end"));
  if (!session.selectedBook || !end.shown) return <p>The book</p>;
  return (
    <BookEndPage
      book={session.selectedBook}
      languageTag="en"
      theme="light"
      leaving={!end.atEnd}
      onLeft={end.bookEnd.settled}
      finished={end.finished}
      onDeclareFinished={end.declareFinished}
      onBack={end.bookEnd.leave}
      onCloseReader={() => opened.push("shelf")}
      onOpenMarks={() => opened.push("marks")}
      onTalk={() => opened.push("talk")}
    />
  );
}

beforeEach(async () => {
  opened = [];
  app = await installAppDom();
  app.native
    .answer("library_get_book", row())
    .answer("annotations_list", [])
    .answer("commit_events", { appended: 1, applied: 1 })
    // A library change reloads the app's reading time (state/ui.ts).
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] })
    // The book's file is not here, and nobody is signed in to fetch it.
    .answer("sync_profile_get", {
      syncEnabled: false,
      remoteAccountId: null,
      encryptionKeyRef: null,
      lastPushAt: null,
      lastPullAt: null,
    })
    .answer("book_archive_open", null)
    .answer("get_blob_info", null)
    .answer("reading_sessions_pending", [])
    .answer(
      "reading_session_position",
      (args: { bookId: string; localDay: string; localHour: number; atEpochMs: number; progress: object }) => ({
        bookId: args.bookId,
        localDay: args.localDay,
        localHour: args.localHour,
        ms: 0,
        startedAt: args.atEpochMs,
        lastAt: args.atEpochMs,
        progress: args.progress,
        positionAt: args.atEpochMs,
        positionCounter: 0,
      }),
    );
  await app.render(<Reader />);
});
afterEach(async () => {
  await act(async () => session.closeReader());
  await app.cleanup();
});

const open = (patch?: Partial<LibraryBookRow>) => act(async () => session.openReader(book(patch)));
const turnPastTheLastPage = () => act(async () => end.bookEnd.open());
const page = () => app.screen.findByRole("region", { name: "The end of Dune" });
const button = (name: string) => app.screen.getByRole("button", { name });

/** What the store was told of the book being finished, in order. */
const verdicts = () =>
  (app.native.callsTo("commit_events") as Array<{ events: Array<{ type: string; payload: { finished?: boolean } }> }>)
    .flatMap((commit) => commit.events)
    .filter((event) => event.type === "book.finished")
    .map((event) => event.payload.finished);
/** The status each page noted for the session's close would leave the book with. */
const noted = () =>
  (app.native.callsTo("reading_session_position") as Array<{ progress: { status: string } }>).map(
    ({ progress }) => progress.status,
  );

test("the end of a book is its colophon, and coming to it finishes the book once", async () => {
  await open();
  await turnPastTheLastPage();
  const text = (await page()).textContent;
  expect(text).toContain("Dune");
  expect(text).toContain("Frank Herbert");
  await eventually(() => expect(verdicts()).toEqual([true]));
  await eventually(() => expect(session.selectedBook?.readingStatus).toBe("finished"));
  expect(button("Not finished yet")).toBeDefined();
  // The controls that were up for the page before are put away.
  expect(opened).toEqual(["end"]);

  // Back to the last page and on again: nothing more to declare.
  await act(async () => end.bookEnd.leave());
  await turnPastTheLastPage();
  await page();
  expect(verdicts()).toEqual([true]);
  expect(app.screen.queryByRole("status")).toBeNull();
});

test("a book the reader is not done with stays so, on this page, on the next visit to it and once it is closed", async () => {
  await open();
  await act(async () => session.handleEpubProgressChange(lastPage));
  // The last page was the end already: coming to this one declares nothing.
  expect(session.selectedBook?.readingStatus).toBe("finished");
  await turnPastTheLastPage();
  await page();
  expect(verdicts()).toEqual([]);

  await app.user.click(button("Not finished yet"));
  await eventually(() => expect(verdicts()).toEqual([false]));
  expect(await app.screen.findByRole("button", { name: "I’ve finished it" })).toBeDefined();
  expect(session.selectedBook).toMatchObject({ readingStatus: "reading", finishedAt: null });
  // The page the session closes on says it too, or closing would finish the book again.
  await eventually(() => expect(noted()).toEqual(["finished", "reading"]));

  await act(async () => end.bookEnd.leave());
  await act(async () => session.handleEpubProgressChange(lastPage));
  await turnPastTheLastPage();
  expect(await app.screen.findByRole("button", { name: "I’ve finished it" })).toBeDefined();
  expect(verdicts()).toEqual([false]);
  await eventually(() => expect(noted().at(-1)).toBe("reading"));

  // Until they say so.
  await app.user.click(button("I’ve finished it"));
  await eventually(() => expect(verdicts()).toEqual([false, true]));
  await eventually(() => expect(noted().at(-1)).toBe("finished"));
});

test("a change the store refuses is said so, and the page says what the store has", async () => {
  await open({ readingStatus: "finished", progressPercent: 100 });
  await turnPastTheLastPage();
  await page();
  app.native.fail("commit_events", "db/locked", "database is locked");
  await app.user.click(button("Not finished yet"));
  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn’t save the finished state");
  expect(toast.textContent).not.toContain("database is locked");
  await eventually(() => expect(button("Not finished yet")).toBeDefined());
  expect(session.selectedBook?.readingStatus).toBe("finished");
});

test("two quick changes of mind are kept in the order they were made", async () => {
  await open({ readingStatus: "finished", progressPercent: 100 });
  await turnPastTheLastPage();
  await page();
  const held: Array<(value: unknown) => void> = [];
  app.native.answer("commit_events", () => new Promise((resolve) => held.push(resolve)));
  await app.user.click(button("Not finished yet"));
  await app.user.click(button("I’ve finished it"));
  // What was asked last shows at once, and through the first answer.
  expect(button("Not finished yet")).toBeDefined();
  await eventually(() => expect(held).toHaveLength(1));
  await act(async () => held[0]!({ appended: 1, applied: 1 }));
  await eventually(() => expect(held).toHaveLength(2));
  expect(button("Not finished yet")).toBeDefined();
  await act(async () => held[1]!({ appended: 1, applied: 1 }));
  await eventually(() => expect(session.selectedBook?.readingStatus).toBe("finished"));
  expect(verdicts()).toEqual([false, true]);
});

test("a book gone from the library is said so, and nothing is committed", async () => {
  await open({ readingStatus: "finished", progressPercent: 100 });
  await turnPastTheLastPage();
  await page();
  app.native.answer("library_get_book", null);
  await app.user.click(button("Not finished yet"));
  expect((await app.screen.findByRole("status")).textContent).toContain("This book is no longer in the library.");
  expect(verdicts()).toEqual([]);
});

test("what there is to do with a book just read: its marks, a talk about it, the shelf", async () => {
  storeKeepsAnnotations(app.native, [highlight]);
  await open();
  await turnPastTheLastPage();
  await page();
  await app.user.click(await app.screen.findByRole("button", { name: "See your 1 mark" }));
  await app.user.click(button("Talk about this book"));
  await app.user.click(button("Back to the shelf"));
  expect(opened).toEqual(["end", "marks", "talk", "shelf"]);
});

test("a book without a mark offers none to see", async () => {
  await open();
  await turnPastTheLastPage();
  await page();
  await eventually(() => expect(app.native.callsTo("annotations_list")).not.toHaveLength(0));
  await app.screen.findByRole("button", { name: "Talk about this book" });
  expect(app.screen.queryByRole("button", { name: /your \d+ mark/ })).toBeNull();
});

test("marks that could not be read are said so and read again on request; the colophon stands meanwhile", async () => {
  app.native.fail("annotations_list", "db/locked", "database is locked");
  await open();
  await turnPastTheLastPage();
  const retry = await app.screen.findByRole("button", { name: "Try again" });
  const text = (await page()).textContent;
  expect(text).toContain("Frank Herbert");
  expect(text).not.toContain("database is locked");
  storeKeepsAnnotations(app.native, [highlight]);
  await app.user.click(retry);
  expect(await app.screen.findByRole("button", { name: "See your 1 mark" })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a book is closed on in its own language, whatever the app speaks", async () => {
  await open({ title: "紅樓夢", author: "曹雪芹" });
  await turnPastTheLastPage();
  const region = await app.screen.findByRole("region", { name: "The end of 紅樓夢" });
  // The words of a language the app is not in are loaded for the book.
  await eventually(() => expect(region.querySelector("[lang^=zh]")?.textContent).toContain("曹雪芹"));
  expect(button("Back to the shelf")).toBeDefined();
});
