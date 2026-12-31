/**
 * The reader's bookmarks as the desktop app runs them: the notes list's
 * bookmark rows (`ReaderNotesList`), `useReaderBookmarks` and
 * `useReaderBookmarkActions`, the bookmarks domain's reads and commands and
 * their event commit, with only the native store answered (`bookmarks_list`,
 * `commit_events`). The harness wires them as `ReaderShellOverlay` does.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Bookmark } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { emitAppEvent } from "@/platform/app-events";
import { ReaderNotesList } from "../components/ReaderNotesList";
import { useReaderBookmarkActions } from "./useReaderBookmarkActions";
import { useReaderBookmarks } from "./useReaderBookmarks";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

const bookmark = (id: string, bookId: string, name: string): Bookmark => ({
  id,
  bookId,
  name,
  kind: "location",
  target: { contentVersion: "v1", cfi: `epubcfi(/6/4!/4/${id.length * 2})` },
  createdAt: "2026-12-20T10:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
});
const sietch = bookmark("bm-sietch", "book-dune", "Sietch Tabr");
const arrakeen = bookmark("bm-arrakeen", "book-dune", "Arrakeen");

/** The book's bookmarks in the notes list, wired as the reader's shell wires them. */
function BookmarksHarness({ bookId }: { bookId: string }) {
  const { bookmarks, failed, error, retry } = useReaderBookmarks(bookId);
  const actions = useReaderBookmarkActions();
  return (
    <ReaderNotesList
      annotations={[]}
      tocEntries={[]}
      onNavigate={() => {}}
      onDelete={() => {}}
      bookmarks={{
        bookmarks,
        failed,
        error,
        onRetry: retry,
        onOpen: (entry) => void actions.open(entry),
        onRename: actions.rename,
        onRemove: (entry) => void actions.remove(entry),
      }}
    />
  );
}

/** The store's bookmarks per book, read again whenever the reader asks. */
function storeBookmarks(initial: Record<string, Bookmark[]>) {
  let stored = initial;
  app.native.answer("bookmarks_list", ({ bookId }: { bookId: string }) => stored[bookId] ?? []);
  return {
    list(next: Record<string, Bookmark[]>) {
      stored = next;
    },
  };
}

function committed() {
  const commits = app.native.callsTo("commit_events") as Array<{ events: Array<{ type: string; payload: unknown }> }>;
  return commits.flatMap((commit) => commit.events.map((event) => [event.type, event.payload]));
}

test("bookmarks the store cannot read are an error in the app's words with a retry, never the empty hint", async () => {
  app.native.fail("bookmarks_list", "db/locked", "database is locked");
  await app.render(<BookmarksHarness bookId="book-dune" />);

  await app.screen.findByText(/ReadAware is busy with your library/);
  expect(app.screen.queryByText(/database is locked/)).toBeNull();
  expect(app.screen.queryByText(/No bookmarks, highlights or notes yet/)).toBeNull();

  storeBookmarks({ "book-dune": [sietch] });
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  expect(await app.screen.findByRole("button", { name: /^Sietch Tabr/ })).toBeDefined();
  expect(app.screen.queryByText(/ReadAware is busy with your library/)).toBeNull();
});

test("a bookmark read that cannot succeed by trying again offers no retry", async () => {
  app.native.fail("bookmarks_list", "db/error", "database disk image is malformed");
  await app.render(<BookmarksHarness bookId="book-dune" />);

  await app.screen.findByText(/ReadAware had a problem reading or saving your library/);
  expect(app.screen.queryByText(/malformed/)).toBeNull();
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("removing a bookmark commits it through the event log, and the list follows", async () => {
  const store = storeBookmarks({ "book-dune": [sietch, arrakeen] });
  await app.render(<BookmarksHarness bookId="book-dune" />);
  await app.screen.findByRole("button", { name: /^Arrakeen/ });

  app.native.answer("commit_events", () => {
    store.list({ "book-dune": [sietch] });
    return { appended: 1, applied: 1 };
  });
  await app.user.click(app.screen.getByRole("button", { name: "Actions for “Arrakeen”" }));
  await app.user.click(await app.screen.findByRole("menuitem", { name: "Delete" }));

  expect(committed()).toEqual([["bookmark.removed", { bookmarkId: "bm-arrakeen", bookId: "book-dune" }]]);
  expect((await app.screen.findByRole("status")).textContent).toContain("Bookmark removed");
  await eventually(() => expect(app.screen.queryByRole("button", { name: /^Arrakeen/ })).toBeNull());
  expect(app.screen.getByRole("button", { name: /^Sietch Tabr/ })).toBeDefined();
});

test("a removal the store refuses keeps the bookmark and says why", async () => {
  storeBookmarks({ "book-dune": [arrakeen] });
  await app.render(<BookmarksHarness bookId="book-dune" />);
  await app.screen.findByRole("button", { name: /^Arrakeen/ });
  app.native.fail("commit_events", "db/locked", "database is locked");

  await app.user.click(app.screen.getByRole("button", { name: "Actions for “Arrakeen”" }));
  await app.user.click(await app.screen.findByRole("menuitem", { name: "Delete" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expect(toast.textContent).not.toContain("Bookmark removed");
  expect(app.screen.getByRole("button", { name: /^Arrakeen/ })).toBeDefined();
});

test("bookmarks synced from another device appear without reopening the book", async () => {
  const store = storeBookmarks({ "book-dune": [sietch] });
  await app.render(<BookmarksHarness bookId="book-dune" />);
  await app.screen.findByRole("button", { name: /^Sietch Tabr/ });

  store.list({ "book-dune": [sietch, arrakeen] });
  emitAppEvent("projections-invalidated", { source: "remote" });

  expect(await app.screen.findByRole("button", { name: /^Arrakeen/ })).toBeDefined();
});

test("switching books shows only the new book's bookmarks, even when the old book's read answers last", async () => {
  let answerDune!: () => void;
  app.native.answer("bookmarks_list", ({ bookId }: { bookId: string }) =>
    bookId === "book-dune"
      ? new Promise((resolve) => (answerDune = () => resolve([sietch])))
      : [bookmark("bm-caladan", "book-caladan", "Castle Caladan")],
  );
  await app.render(<BookmarksHarness bookId="book-dune" />);
  await app.render(<BookmarksHarness bookId="book-caladan" />);
  await app.screen.findByRole("button", { name: /^Castle Caladan/ });

  answerDune();
  await eventually(() => expect(app.native.callsTo("bookmarks_list")).toHaveLength(2));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(app.screen.queryByRole("button", { name: /^Sietch Tabr/ })).toBeNull();
  expect(app.screen.getByRole("button", { name: /^Castle Caladan/ })).toBeDefined();
});

test("a rename the store refuses keeps the name that was typed, to save again, and says why", async () => {
  storeBookmarks({ "book-dune": [sietch] });
  await app.render(<BookmarksHarness bookId="book-dune" />);
  await app.user.click(await app.screen.findByRole("button", { name: "Actions for “Sietch Tabr”" }));
  await app.user.click(await app.screen.findByRole("menuitem", { name: "Rename" }));
  const field = app.screen.getByRole("textbox", { name: "Bookmark name" });
  await app.user.clear(field);
  await app.user.type(field, "The cave of birds");
  app.native.fail("commit_events", "db/locked", "database is locked");

  await app.user.keyboard("{Enter}");

  const toast = await app.screen.findByRole("status");
  expect(committed()).toEqual([
    ["bookmark.renamed", { bookmarkId: "bm-sietch", bookId: "book-dune", name: "The cave of birds" }],
  ]);
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  // Nothing was renamed: what was typed is still there to save again.
  expect((app.screen.getByRole("textbox", { name: "Bookmark name" }) as HTMLInputElement).value).toBe(
    "The cave of birds",
  );
});

test("a saved rename commits once, closes the field and lists the store's name", async () => {
  const store = storeBookmarks({ "book-dune": [sietch] });
  await app.render(<BookmarksHarness bookId="book-dune" />);
  await app.user.click(await app.screen.findByRole("button", { name: "Actions for “Sietch Tabr”" }));
  await app.user.click(await app.screen.findByRole("menuitem", { name: "Rename" }));
  const field = app.screen.getByRole("textbox", { name: "Bookmark name" });
  await app.user.clear(field);
  await app.user.type(field, "The cave of birds");
  app.native.answer("commit_events", () => {
    store.list({ "book-dune": [{ ...sietch, name: "The cave of birds" }] });
    return { appended: 1, applied: 1 };
  });

  // Enter saves; the blur as the field closes must not save it a second time.
  await app.user.keyboard("{Enter}");

  expect(await app.screen.findByRole("button", { name: /^The cave of birds/ })).toBeDefined();
  expect(app.screen.queryByRole("textbox", { name: "Bookmark name" })).toBeNull();
  expect(committed()).toEqual([
    ["bookmark.renamed", { bookmarkId: "bm-sietch", bookId: "book-dune", name: "The cave of birds" }],
  ]);
});

test("a deleted bookmark comes back with Undo, the same one", async () => {
  const store = storeBookmarks({ "book-dune": [arrakeen] });
  await app.render(<BookmarksHarness bookId="book-dune" />);
  await app.screen.findByRole("button", { name: /^Arrakeen/ });
  app.native.answer("commit_events", ({ events }: { events: { type: string }[] }) => {
    store.list({ "book-dune": events[0]!.type === "bookmark.created" ? [arrakeen] : [] });
    return { appended: 1, applied: 1 };
  });
  await app.user.click(app.screen.getByRole("button", { name: "Actions for “Arrakeen”" }));
  await app.user.click(await app.screen.findByRole("menuitem", { name: "Delete" }));
  const notice = await app.screen.findByRole("status");
  await eventually(() => expect(app.screen.queryByRole("button", { name: /^Arrakeen/ })).toBeNull());

  await app.user.click(app.within(notice).getByRole("button", { name: "Undo" }));

  expect(await app.screen.findByRole("button", { name: /^Arrakeen/ })).toBeDefined();
  const { id, bookId, name, kind, target } = arrakeen;
  expect(committed().at(-1)).toEqual(["bookmark.created", { bookmarkId: id, bookId, name, kind, target }]);
});
