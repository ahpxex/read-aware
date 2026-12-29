/**
 * The reader's book search over its bookmarks, highlights and notes as the
 * desktop app runs it: `ReaderSearchPanel` fed by `useReaderBookmarks` and
 * `useBookAnnotations` through their domains' reads, wired as
 * `ReaderShellOverlay` wires them. Only the native store answers
 * (`bookmarks_list`, the book's annotations, and `set_kv` for the query the
 * search remembers). The text search is not shown here (`shown` is false), so it
 * reads nothing.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Bookmark } from "@read-aware/core";
import type { Note, Observed } from "@/features/annotations";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { useBookAnnotations } from "@/features/annotations/hooks/useBookAnnotations";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { bookSearchSession } from "../hooks/useContentsSearch";
import { useReaderBookmarks } from "../hooks/useReaderBookmarks";
import { bookSearchKey } from "../lib/book-search-memory";
import { ReaderSearchPanel } from "./ReaderSearchPanel";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // jsdom lays nothing out, and the results list mounts only the rows in view
  // of its scroll area: every box in this window is given the popup's height.
  Object.defineProperty(app.window.Element.prototype, "clientHeight", { configurable: true, get: () => 576 });
  // The search opens on the last query searched in the book: none here.
  await seedLocalKV({ [bookSearchKey("book-dune")]: null });
  // What is typed is remembered for the book once typing settles.
  app.native.answer("set_kv", null);
  bookSearchSession.clear();
});
afterEach(async () => {
  bookSearchSession.clear();
  await app.cleanup();
});

const sietch: Bookmark = {
  id: "bm-sietch",
  bookId: "book-dune",
  name: "Sietch Tabr",
  kind: "location",
  target: { contentVersion: "v1", cfi: "epubcfi(/6/4!/4/2)" },
  createdAt: "2026-12-20T10:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
};

const stillsuit: Observed<Note> = {
  id: "n-stillsuit",
  bookId: "book-dune",
  type: "note",
  cfiRange: "epubcfi(/6/8!/4/2,/1:0,/1:9)",
  chapterHref: "chapter-3.xhtml",
  text: "A stillsuit reclaims the body's water.",
  content: "Sietch survival depends on it",
  createdAt: "2026-12-20T11:00:00.000Z",
  updatedAt: "2026-12-20T11:00:00.000Z",
  // The store's observation token for this read of the mark.
  revision: `ann1:${"0".repeat(63)}1`,
};

/** The book's search, its bookmarks and marks read as the reader's shell reads them. */
function SearchHarness() {
  const { bookmarks, failed, error, retry } = useReaderBookmarks("book-dune");
  const marks = useBookAnnotations("book-dune");
  return (
    <ReaderSearchPanel
      bookId="book-dune"
      shown={false}
      entries={[]}
      annotations={marks.annotations}
      bookmarks={bookmarks ?? []}
      bookmarksFailure={failed ? { cause: { error }, onRetry: retry } : null}
      marksFailure={marks.loadFailed ? { cause: { code: marks.loadErrorCode }, onRetry: marks.refresh } : null}
      onClose={() => {}}
      onBookmarkSelect={async () => true}
      onJumped={() => {}}
    />
  );
}

test("bookmarks the store cannot read are a failure in the search, in the app's words, never no match", async () => {
  app.native.answer("annotations_list", []);
  app.native.fail("bookmarks_list", "db/locked", "database is locked");
  await app.render(<SearchHarness />);
  await app.user.type(app.screen.getByRole("searchbox", { name: "Search this book" }), "Sietch");

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("Your bookmarks couldn’t be searched.");
  expect(alert.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(alert.textContent).not.toContain("database is locked");

  // Read again, the bookmark is found.
  app.native.answer("bookmarks_list", [sietch]);
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  expect(await app.screen.findByRole("button", { name: "Sietch Tabr" })).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("a bookmark read that trying again cannot fix offers no retry in the search", async () => {
  app.native.answer("annotations_list", []);
  app.native.fail("bookmarks_list", "db/error", "database disk image is malformed");
  await app.render(<SearchHarness />);
  await app.user.type(app.screen.getByRole("searchbox", { name: "Search this book" }), "Sietch");

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("Your bookmarks couldn’t be searched.");
  expect(alert.textContent).not.toContain("malformed");
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("highlights and notes the store cannot read are a failure in the search, never no match", async () => {
  app.native.answer("bookmarks_list", []);
  app.native.fail("annotations_list", "db/locked", "database is locked");
  await app.render(<SearchHarness />);
  await app.user.type(app.screen.getByRole("searchbox", { name: "Search this book" }), "Sietch");

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("Your highlights and notes couldn’t be searched.");
  expect(alert.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(alert.textContent).not.toContain("database is locked");

  // Read again, the note is found.
  app.native.answer("annotations_list", [stillsuit]);
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  expect(await app.screen.findByRole("button", { name: /Sietch survival depends on it/ })).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("a highlights and notes read that trying again cannot fix offers no retry in the search", async () => {
  app.native.answer("bookmarks_list", []);
  app.native.fail("annotations_list", "db/error", "database disk image is malformed");
  await app.render(<SearchHarness />);
  await app.user.type(app.screen.getByRole("searchbox", { name: "Search this book" }), "Sietch");

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("Your highlights and notes couldn’t be searched.");
  expect(alert.textContent).not.toContain("malformed");
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
});
