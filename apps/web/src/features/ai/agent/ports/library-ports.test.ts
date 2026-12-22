/**
 * The agent's bookmarks and context exports over the domains they stand on:
 * which book each call names, and that a change is recorded as the agent's.
 * Only the native store answers.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { BookmarkTarget } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { agentResources } from "@/services/resources";
import { createBookmarksPort } from "./bookmarks-port";
import { createContextBundlePort } from "./context-bundle-port";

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
  app.native
    .answer("library_load", [libraryBookRow("emma")])
    .answer("reading_time_load", { totals: [], daily: [], hourly: [] })
    .fail("resource_open_book", "fs/not-found", "gone");
  await expect((async () => agentResources("global-thread").openBook("emma"))()).rejects.toMatchObject({
    code: "fs/not-found",
  });
});
