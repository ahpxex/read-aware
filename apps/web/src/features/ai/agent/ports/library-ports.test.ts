/**
 * The agent's books and bookmarks over the domains they stand
 * on: which book each call names, and that a change is recorded as the agent's.
 * Only the native store answers.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { BookmarkTarget } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { createBookmarksPort } from "./bookmarks-port";
import { createBookTextPort } from "./book-text-port";
import { createLibraryPort } from "./library-port";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("commit_events", { appended: 1, applied: 1 }).answer("bookmarks_list", []);
});
afterEach(() => app.cleanup());

const committed = () =>
  (app.native.callsTo("commit_events") as { events: { type: string; payload: object; origin?: string }[] }[]).flatMap(
    ({ events }) => events,
  );

test("books are read by name and counted without reading the library", async () => {
  const rows = [libraryBookRow("emma"), libraryBookRow("walden", { readingStatus: "finished" })];
  app.native
    .answer("library_get_books", rows)
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] })
    .answer("library_counts", { books: 10_000, collections: { classics: 40 } });
  const port = createLibraryPort();
  const books = await port.getBooks(["walden", "ghost", "emma"]);
  expect(books.map(({ id, status }) => [id, status])).toEqual([
    ["walden", "finished"],
    ["emma", "unread"],
  ]);
  expect(await port.countBooks()).toEqual({ books: 10_000, collections: { classics: 40 } });
  expect(app.native.callsTo("library_load")).toEqual([]);
});

test("a shelf search is one call to the store, and passes on what it covered", async () => {
  const answer = {
    hits: [{ bookId: "emma", chapterIndex: 2, snippet: "a white whale", offset: 5, match: "exact" }],
    searched: 1,
    withoutText: 9_999,
    notReached: 0,
    truncated: false,
  };
  app.native.answer("book_text_search_shelf", answer);
  expect(await createBookTextPort().searchShelf({ queries: ["whale"] })).toEqual(answer as never);
  expect(app.native.callsTo("book_text_search_shelf")).toMatchObject([
    { bookIds: null, virtualVersions: {}, queries: ["whale"], limit: 16 },
  ]);
  expect(app.native.callsTo("library_load")).toEqual([]);
});

test("bookmarks are listed for one book, or for the whole library when none is named", async () => {
  const port = createBookmarksPort();
  await port.list({ bookId: "walden" });
  await port.list({});
  await port.list();
  expect(app.native.callsTo("bookmarks_list")).toEqual([{ bookId: "walden" }, { bookId: null }, { bookId: null }]);
});

test("a bookmark the agent makes, renames and removes keeps its book", async () => {
  const port = createBookmarksPort();
  const target: BookmarkTarget = { contentVersion: "a".repeat(64), cfi: "epubcfi(/6/4!/4/2)" };
  const made = await port.create({ bookId: "walden", name: " The pond ", kind: "location", target });
  await port.rename(made, "Ice");
  await port.remove(made);
  expect(committed()).toMatchObject([
    { type: "bookmark.created", payload: { bookmarkId: made.id, bookId: "walden", name: "The pond", target } },
    { type: "bookmark.renamed", payload: { bookmarkId: made.id, bookId: "walden", name: "Ice" } },
    { type: "bookmark.removed", payload: { bookmarkId: made.id, bookId: "walden" } },
  ]);
});
