/**
 * The agent's books, bookmarks and context exports over the domains they stand
 * on: which book each call names, and that a change is recorded as the agent's.
 * Only the native store answers.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { BookmarkTarget } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { agentResources } from "@/services/resources";
import { createBookmarksPort } from "./bookmarks-port";
import { createContextBundlePort } from "./context-bundle-port";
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

test("exporting one book's context gives its conversation no way to another book's files", async () => {
  const port = createContextBundlePort();
  app.native.fail("profile_initialize", "db/error", "disk I/O error");
  await expect(
    port.export("book-thread", {
      kind: "book_memory_context",
      scope: { kind: "book", id: "walden" },
      version: `cb1:${"a".repeat(64)}`,
    }),
  ).rejects.toThrow();
  await expect((async () => agentResources("book-thread").openBook("emma"))()).rejects.toMatchObject({
    code: "memory/forbidden",
  });
  expect(app.native.callsTo("resource_open_book")).toEqual([]);

  await expect(
    port.export("global-thread", {
      kind: "user_profile_context",
      scope: { kind: "user" },
      version: `cb1:${"a".repeat(64)}`,
    }),
  ).rejects.toThrow();
  app.native.answer("library_get_book", libraryBookRow("emma")).fail("resource_open_book", "fs/not-found", "gone");
  await expect((async () => agentResources("global-thread").openBook("emma"))()).rejects.toMatchObject({
    code: "fs/not-found",
  });
});
