/**
 * The shelf as the desktop app runs it: `LibraryWorkspace` over the library
 * controller (`useLibraryController`: the store's load and live refresh, the
 * shelf's commands and their rollback), the library domain and its event
 * commit, wired the way `App` wires them. Only the native store answers
 * (`library_load`, `library_list_collections`, `commit_events`, …).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { wait } from "@read-aware/ui/testing";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { eventually } from "@tests/helpers/eventually";
import { PageContext } from "@/state/page";
import { emitAppEvent } from "@/platform/app-events";
import { activeCollectionAtom, shelfSelectionAtom, shelfViewAtom } from "@/state/ui";
import { registerBookLabelsContribution, registerShelfFacetContribution } from "@/features/plugins/state/contributions";
import { DEFAULT_SHELF_VIEW } from "@/features/shelf/lib/shelf-view";
import { ShelfViewMenu } from "@/features/shelf/components/ShelfViewMenu";
import { BOOK_DRAG_TYPE } from "@/features/shelf/lib/book-drag";
import { PageTitleSlot } from "@/features/navigation/components/PageTitle";
import { useLibraryController } from "../hooks/useLibraryController";
import type { Collection, LibraryBookRow } from "../lib/library-types";
import {
  libraryBooksAtom,
  libraryCollectionsAtom,
  libraryLoadFailureAtom,
  libraryReadyAtom,
} from "../state/library-store";
import { ShelfSourceContext } from "../state/shelf-source";
import { LibraryWorkspace } from "./LibraryWorkspace";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // The shelf's projection is the app's module state: each test starts from a shelf never read.
  const store = getDefaultStore();
  store.set(libraryBooksAtom, [], "system");
  store.set(libraryCollectionsAtom, [], "system");
  store.set(libraryReadyAtom, false);
  store.set(libraryLoadFailureAtom, null);
  store.set(activeCollectionAtom, null);
  store.set(shelfSelectionAtom, { active: false, ids: [] });
  app.native.answer("set_kv", null);
  store.set(shelfViewAtom, DEFAULT_SHELF_VIEW);
});
afterEach(() => app.cleanup());

/** The shelf, wired to the controller as `App` wires it. */
function Shelf() {
  const library = useLibraryController();
  return (
    <ShelfSourceContext.Provider
      value={{
        isReady: library.libraryReady,
        loadFailure: library.loadFailure,
        onRetryLoad: library.retryLoad,
        books: library.books,
        pendingBooks: library.pendingBooks,
        collections: library.collections,
        importingCount: library.importingCount,
        onImport: library.openImportPicker,
        onOpenBook: () => {},
        onRemoveBook: library.handleRemoveBook,
        onToggleStar: library.handleToggleStar,
        onUpdateBookMetadata: library.handleUpdateBookMetadata,
        onBulkRemove: library.handleRemoveMany,
        onCreateCollection: library.handleCreateCollection,
        onRenameCollection: library.handleRenameCollection,
        onOpenCollection: library.handleOpenCollection,
        onDeleteCollection: library.handleDeleteCollection,
        onSetBooksCollection: library.handleSetBooksCollection,
      }}
    >
      <PageContext.Provider value="shelf">
        <LibraryWorkspace />
      </PageContext.Provider>
    </ShelfSourceContext.Provider>
  );
}

/** A `books` row as the store serves it: settled, cover checked, nothing to catch up on. */
function row(id: string, title: string, patch: Partial<LibraryBookRow> = {}): LibraryBookRow {
  return libraryBookRow(id, { title, author: "Henry David Thoreau", ...patch });
}

/** The store's shelf, read again on every library change. */
function storeLibrary(books: LibraryBookRow[], collections: Collection[] = []) {
  const state = { books, collections };
  app.native.answer("library_load", () => state.books);
  app.native.answer("library_list_collections", () => state.collections);
  // Every full read asks which books still owe the file metadata extraction (book-enrichment.ts).
  app.native.answer("library_books_needing_extraction", []);
  return state;
}

test("a library the store cannot read is an error with a retry, never the empty shelf's invitation", async () => {
  app.native.fail("library_load", "db/locked", "database is locked");
  app.native.answer("library_list_collections", []);
  await app.render(<Shelf />);

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("Couldn’t read your library");
  // In the app's words, not the store's.
  expect(alert.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(alert.textContent).not.toContain("database is locked");
  expect(app.screen.queryByText("Import your first book")).toBeNull();
  // The failure is on the page; a toast on top would say it twice.
  expect(app.screen.queryByRole("status")).toBeNull();

  storeLibrary([row("walden", "Walden")]);
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  expect(await app.screen.findByRole("button", { name: "Info about Walden" })).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
});

/** The events each `commit_events` call carried, in order. */
function committed() {
  const commits = app.native.callsTo("commit_events") as Array<{ events: Array<{ type: string; payload: unknown }> }>;
  return commits.flatMap((commit) => commit.events.map((event) => [event.type, event.payload]));
}

test("a removed book whose file stays behind leaves the shelf and says the cleanup, not the removal, failed", async () => {
  const store = storeLibrary([row("walden", "Walden")]);
  await app.render(<Shelf />);
  await app.user.click(await app.screen.findByRole("button", { name: "Remove Walden" }));
  expect(app.screen.getByRole("dialog", { name: "Remove book?" })).toBeDefined();

  app.native.answer("commit_events", () => {
    store.books = [];
    return { appended: 1, applied: 1 };
  });
  app.native.fail("library_release_book_files", "fs/permission", "Operation not permitted (os error 1)");
  app.native.answer("book_text_remove", null);
  // Every library change also reloads the app's reading time (state/ui.ts).
  app.native.answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
  await app.user.click(app.screen.getByRole("button", { name: "Remove book" }));

  // The book is gone: what failed is the cleanup after it, and the toast says that.
  const toast = await app.screen.findByRole("status");
  expect(committed()).toEqual([["book.removed", { bookId: "walden" }]]);
  expect(toast.textContent).toContain("The book was removed, but its local file cleanup did not finish.");
  expect(toast.textContent).not.toContain("permission");
  expect(toast.textContent).not.toContain("os error");
  expect(app.screen.queryByRole("button", { name: "Info about Walden" })).toBeNull();
  // Its extracted text goes with it, once.
  await wait(0);
  expect(app.native.callsTo("book_text_remove")).toEqual([{ bookId: "walden" }]);
});

test("removed books whose files stay behind are counted in the notice", async () => {
  const store = storeLibrary([row("walden", "Walden"), row("emma", "Emma")]);
  await app.render(<Shelf />);
  await app.screen.findByRole("button", { name: "Info about Emma" });
  await act(async () => getDefaultStore().set(shelfSelectionAtom, { active: true, ids: ["walden", "emma"] }));
  await app.user.click(await app.screen.findByRole("button", { name: "Remove selected" }));
  expect(await app.screen.findByRole("dialog", { name: "Remove 2 books?" })).toBeDefined();

  app.native.answer("commit_events", () => {
    store.books = [];
    return { appended: 2, applied: 2 };
  });
  app.native.fail("library_release_book_files", "fs/permission", "Operation not permitted (os error 1)");
  app.native.answer("book_text_remove", null);
  app.native.answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
  await app.user.click(app.screen.getByRole("button", { name: "Remove books" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("The 2 books were removed, but local file cleanup did not finish.");
});

test("a selected book removed elsewhere leaves the selection, so the toolbar counts and removes only what is still there", async () => {
  const store = storeLibrary([row("walden", "Walden"), row("emma", "Emma"), row("persuasion", "Persuasion")]);
  app.native.answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
  await app.render(<Shelf />);
  await app.screen.findByRole("button", { name: "Info about Emma" });
  await act(async () => getDefaultStore().set(shelfSelectionAtom, { active: true, ids: ["walden", "emma"] }));
  expect(await app.screen.findByText("2 selected")).toBeDefined();

  // Another device removes Emma; the change syncs in and the shelf reads it.
  store.books = [row("walden", "Walden"), row("persuasion", "Persuasion")];
  await act(async () => emitAppEvent("library-changed", {}, "system"));
  await eventually(() => expect(app.screen.queryByRole("button", { name: "Info about Emma" }) === null).toBe(true));

  expect(app.screen.getByText("1 selected")).toBeDefined();
  await app.user.click(app.screen.getByRole("button", { name: "Remove selected" }));
  expect(await app.screen.findByRole("dialog", { name: "Remove 1 book?" })).toBeDefined();
  app.native.answer("commit_events", () => {
    store.books = [row("persuasion", "Persuasion")];
    return { appended: 1, applied: 1 };
  });
  app.native.answer("library_release_book_files", null);
  app.native.answer("book_text_remove", null);
  await app.user.click(app.screen.getByRole("button", { name: "Remove book" }));

  await eventually(() => expect(committed()).toEqual([["book.removed", { bookId: "walden" }]]));
});

test("after a selected book is removed elsewhere, the toolbar still offers to select the books left unselected", async () => {
  const store = storeLibrary([row("walden", "Walden"), row("emma", "Emma"), row("persuasion", "Persuasion")]);
  app.native.answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
  await app.render(<Shelf />);
  await app.screen.findByRole("button", { name: "Info about Emma" });
  await act(async () => getDefaultStore().set(shelfSelectionAtom, { active: true, ids: ["walden", "emma"] }));

  store.books = [row("walden", "Walden"), row("persuasion", "Persuasion")];
  await act(async () => emitAppEvent("library-changed", {}, "system"));
  await eventually(() => expect(app.screen.queryByRole("button", { name: "Info about Emma" }) === null).toBe(true));

  // Two books on the shelf, one of them selected: not all of them.
  await app.user.click(app.screen.getByRole("button", { name: "Select all" }));
  expect(app.screen.getByText("2 selected")).toBeDefined();
  expect(app.screen.getByRole("button", { name: "Clear" })).toBeDefined();
});

const philosophy: Collection = {
  id: "philosophy",
  name: "Philosophy",
  createdAt: "2026-11-01T10:00:00.000Z",
  lastOpenedAt: null,
};

test("a collection delete the store refuses brings the collection back with its books, and says why", async () => {
  storeLibrary([row("walden", "Walden", { collectionId: "philosophy" }), row("emma", "Emma")], [philosophy]);
  await app.render(<Shelf />);
  // Opening the collection is recorded, as opening a book is.
  app.native.answer("commit_events", { appended: 1, applied: 1 });
  // Every library change also reloads the app's reading time (state/ui.ts).
  app.native.answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
  await app.user.click(await app.screen.findByRole("button", { name: /Philosophy/ }));
  await app.screen.findByRole("heading", { name: "Philosophy" });
  expect(committed()).toEqual([["collection.opened", { collectionId: "philosophy" }]]);
  await app.user.click(app.screen.getByRole("button", { name: "Delete collection" }));
  expect(app.screen.getByRole("dialog", { name: "Delete collection?" })).toBeDefined();
  app.native.fail("commit_events", "db/locked", "database is locked");

  await app.user.click(app.screen.getByRole("button", { name: "Delete" }));

  const toast = await app.screen.findByRole("status");
  expect(committed().slice(1)).toEqual([["collection.removed", { collectionId: "philosophy" }]]);
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  // Read again, the shelf is the store's: the collection stands with Walden in it.
  expect(await app.screen.findByRole("button", { name: /Philosophy/ })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Info about Walden" })).toBeNull();
  expect(app.screen.getByRole("button", { name: "Info about Emma" })).toBeDefined();
});

/** Opens Philosophy from the shelf; opening it is recorded, as opening a book is. */
async function openPhilosophy() {
  app.native.answer("commit_events", { appended: 1, applied: 1 });
  // Every library change also reloads the app's reading time (state/ui.ts).
  app.native.answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
  await app.user.click(await app.screen.findByRole("button", { name: /Philosophy/ }));
  await app.screen.findByRole("heading", { name: "Philosophy" });
}

/** The store refuses the next write, and the library can't be read again either. */
function storeLocked() {
  app.native.fail("library_get_book", "db/locked", "database is locked");
  app.native.fail("commit_events", "db/locked", "database is locked");
  app.native.fail("library_load", "db/locked", "database is locked");
  app.native.fail("library_list_collections", "db/locked", "database is locked");
}

test("a collection delete the store refuses comes back even when the library can't be read again", async () => {
  storeLibrary([row("walden", "Walden", { collectionId: "philosophy" }), row("emma", "Emma")], [philosophy]);
  await app.render(<Shelf />);
  await openPhilosophy();
  await app.user.click(app.screen.getByRole("button", { name: "Delete collection" }));
  storeLocked();

  await app.user.click(app.screen.getByRole("button", { name: "Delete" }));

  expect((await app.screen.findAllByRole("status"))[0]!.textContent).toContain(
    "ReadAware is busy with your library. Try again in a moment.",
  );
  // The store still has the collection, with Walden in it: so does the shelf.
  expect(await app.screen.findByRole("button", { name: /Philosophy/ })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Info about Walden" })).toBeNull();
  expect(app.screen.getByRole("button", { name: "Info about Emma" })).toBeDefined();
});

test("a rename the store refuses goes back to the old name even when the library can't be read again", async () => {
  storeLibrary([row("walden", "Walden", { collectionId: "philosophy" })], [philosophy]);
  await app.render(<Shelf />);
  await openPhilosophy();
  await app.user.click(app.screen.getByRole("button", { name: "Rename collection" }));
  const name = app.screen.getByRole("textbox", { name: "Collection name" });
  await app.user.clear(name);
  await app.user.type(name, "Essays");
  storeLocked();

  await app.user.keyboard("{Enter}");

  await app.screen.findAllByRole("status");
  expect(await app.screen.findByRole("heading", { name: "Philosophy" })).toBeDefined();
  expect(app.screen.queryByRole("heading", { name: "Essays" })).toBeNull();
});

test("books moved into a collection the store refuses stay where they were even when the library can't be read again", async () => {
  storeLibrary([row("walden", "Walden"), row("emma", "Emma")], [philosophy]);
  app.native.answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
  await app.render(<Shelf />);
  await app.screen.findByRole("button", { name: "Info about Walden" });
  await act(async () => getDefaultStore().set(shelfSelectionAtom, { active: true, ids: ["walden"] }));
  await app.user.click(app.screen.getByRole("button", { name: "Add selected to collection" }));
  storeLocked();

  await app.user.click(app.screen.getByRole("button", { name: "Philosophy" }));

  await app.screen.findAllByRole("status");
  // Still on the shelf's top level, outside Philosophy, as the store has it.
  expect(await app.screen.findByRole("button", { name: "Info about Walden" })).toBeDefined();
  expect(app.screen.getByRole("button", { name: "Info about Emma" })).toBeDefined();
});

test("a star the store refuses comes off again, and says why", async () => {
  storeLibrary([row("walden", "Walden")]);
  await app.render(<Shelf />);
  await app.screen.findByRole("button", { name: "Star Walden" });
  // Starring reads the book first (library-db.ts), then commits.
  app.native.answer("library_get_book", row("walden", "Walden"));
  app.native.fail("commit_events", "db/locked", "database is locked");

  await app.user.click(app.screen.getByRole("button", { name: "Star Walden" }));

  const toast = await app.screen.findByRole("status");
  expect(committed()).toEqual([["book.starred", { bookId: "walden", starred: true }]]);
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(app.screen.getByRole("button", { name: "Star Walden" })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Unstar Walden" })).toBeNull();
});

test("a star on a book no longer in the library commits nothing, says so, and the book leaves the shelf", async () => {
  storeLibrary([row("walden", "Walden")]);
  await app.render(<Shelf />);
  await app.screen.findByRole("button", { name: "Star Walden" });
  // Removed on another device; the shelf has not heard yet.
  app.native.answer("library_get_book", null);

  await app.user.click(app.screen.getByRole("button", { name: "Star Walden" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("This book is no longer in the library.");
  expect(app.native.callsTo("commit_events")).toEqual([]);
  // Read again, the shelf is the store's: Walden is gone from it.
  await wait(0);
  expect(app.screen.queryByRole("button", { name: "Info about Walden" })).toBeNull();
});

test("a library change during a read is read again, so the shelf never settles on the older read", async () => {
  const later = [row("walden", "Walden"), row("emma", "Emma")];
  let firstRead: ((books: LibraryBookRow[]) => void) | null = null;
  app.native.answer("library_load", () =>
    firstRead === null ? new Promise<LibraryBookRow[]>((resolve) => (firstRead = resolve)) : later,
  );
  app.native.answer("library_list_collections", []);
  app.native.answer("library_books_needing_extraction", []);
  // A change elsewhere also reloads the app's reading time (state/ui.ts).
  app.native.answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
  await app.render(<Shelf />);
  await wait(0);

  // Something else changed the library while the first read was out.
  await act(async () => emitAppEvent("library-changed", {}, "system"));
  await act(async () => firstRead!([row("walden", "Walden")]));

  expect(await app.screen.findByRole("button", { name: "Info about Emma" })).toBeDefined();
  expect(app.native.callsTo("library_load")).toHaveLength(2);
});

test("opening a collection moves it, and only it, to the front of the shelf; refused, it goes back and says why", async () => {
  const collection = (name: string, lastOpenedAt: string): Collection => ({
    id: name.toLowerCase(),
    name,
    createdAt: "2026-10-01T10:00:00.000Z",
    lastOpenedAt,
  });
  storeLibrary(
    [],
    [collection("Essays", "2026-11-01T10:00:00.000Z"), collection("Philosophy", "2026-11-03T10:00:00.000Z")],
  );
  // A shelf with nothing on it is an invitation; one with a book shows its collections.
  app.native.answer("library_load", [row("emma", "Emma")]);
  await app.render(<Shelf />);
  await app.screen.findByRole("button", { name: /Philosophy/ });
  const order = () =>
    app.screen.getAllByRole("button", { name: /^(Essays|Philosophy)/ }).map((tile) => tile.textContent);
  const [philosophyTile, essaysTile] = order();
  expect(philosophyTile).toContain("Philosophy");
  const commit = Promise.withResolvers<never>();
  app.native.answer("commit_events", () => commit.promise);

  await app.user.click(app.screen.getByRole("button", { name: /Essays/ }));
  await app.screen.findByRole("heading", { name: "Essays" });
  expect(committed()).toEqual([["collection.opened", { collectionId: "essays" }]]);
  const back = () => act(async () => getDefaultStore().set(activeCollectionAtom, null));
  await back();
  expect(order()).toEqual([essaysTile!, philosophyTile!]);

  await act(async () => commit.reject({ code: "db/locked", message: "database is locked" }));
  expect((await app.screen.findByRole("status")).textContent).toContain("ReadAware is busy with your library.");
  await eventually(() => expect(order()).toEqual([philosophyTile!, essaysTile!]));
});

test("a selected book drags the whole selection; any other book drags only itself", async () => {
  storeLibrary([row("walden", "Walden"), row("emma", "Emma"), row("persuasion", "Persuasion")]);
  await app.render(<Shelf />);
  await app.screen.findByRole("button", { name: "Info about Emma" });
  const dragged = async (title: string) => {
    const payload = new Map<string, string>();
    const transfer = {
      types: [] as string[],
      setData: (type: string, data: string) => payload.set(type, data),
      effectAllowed: "",
    };
    const event = new app.window.Event("dragstart", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    // The cover is what is dragged: the draggable button around the book's own.
    const cover = app.screen.getAllByText(title)[0]!.closest('[draggable="true"]')!;
    await act(async () => void cover.dispatchEvent(event));
    await act(async () => void cover.dispatchEvent(new app.window.Event("dragend", { bubbles: true })));
    return JSON.parse(payload.get(BOOK_DRAG_TYPE)!) as string[];
  };
  expect(await dragged("Walden")).toEqual(["walden"]);

  await act(async () => getDefaultStore().set(shelfSelectionAtom, { active: true, ids: ["walden", "emma"] }));
  expect(await dragged("Emma")).toEqual(["walden", "emma"]);
  expect(await dragged("Persuasion")).toEqual(["persuasion"]);
});

test("the title in a phone's header says what the shelf shows, and opens a collection or every book", async () => {
  const essays: Collection = {
    id: "essays",
    name: "Essays",
    createdAt: "2026-12-01T10:00:00.000Z",
    lastOpenedAt: null,
  };
  storeLibrary([row("walden", "Walden", { collectionId: "essays" }), row("cape-cod", "Cape Cod")], [essays]);
  // Opening one is recorded, which the shelf does not wait for.
  app.native.answer("commit_events", { appended: 1, applied: 1 });
  await app.render(
    <>
      <PageTitleSlot page="shelf" />
      <Shelf />
    </>,
  );
  const title = await app.screen.findByRole("combobox", { name: "Collections" });
  expect(title.textContent).toBe("All books");

  await app.user.click(title);
  expect(app.screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["All books, 2", "Essays, 1"]);
  await app.user.click(app.screen.getByRole("option", { name: /^Essays/ }));
  expect(title.textContent).toBe("Essays");
  expect(await app.screen.findByRole("button", { name: "Info about Walden" })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Info about Cape Cod" })).toBeNull();

  await app.user.click(title);
  await app.user.click(app.screen.getByRole("option", { name: /^All books/ }));
  expect(await app.screen.findByRole("button", { name: "Info about Cape Cod" })).toBeDefined();
});

test("without collections the title in a phone's header is only text", async () => {
  storeLibrary([row("walden", "Walden")]);
  await app.render(
    <>
      <PageTitleSlot page="shelf" />
      <Shelf />
    </>,
  );
  expect(await app.screen.findByText("All books")).toBeDefined();
  expect(app.screen.queryByRole("combobox")).toBeNull();
});

const brand = (id: string) => ({ key: `taxonomy:${id}`, pluginId: "taxonomy", pluginName: "Taxonomy", id });

test("the reader groups the shelf by what a plugin offers, and shows one of its groups alone", async () => {
  storeLibrary([row("walden", "Walden"), row("emma", "Emma"), row("dune", "Dune")]);
  const asked: string[][] = [];
  const facet = registerShelfFacetContribution({
    ...brand("subject"),
    title: "Subject",
    provide: ({ bookIds }) => {
      asked.push([...bookIds].sort());
      return Promise.resolve({
        groups: [
          { id: "novel", label: "Novels" },
          { id: "classic", label: "Classics" },
        ],
        books: { emma: ["novel", "classic"], walden: ["classic"] },
      });
    },
  });
  try {
    await app.render(
      <>
        <ShelfViewMenu />
        <Shelf />
      </>,
    );
    await app.screen.findByRole("button", { name: "Info about Walden" });
    // Not asked before it is chosen.
    expect(asked).toEqual([]);
    await app.user.click(app.screen.getByRole("button", { name: "Shelf view" }));
    await app.user.click(app.screen.getByRole("button", { name: "Subject", pressed: false }));
    await app.user.keyboard("{Escape}");

    const headings = () => app.screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
    await app.screen.findByRole("button", { name: /^Novels ?\d+$/ });
    expect(asked).toEqual([["dune", "emma", "walden"]]);
    expect(headings()).toEqual(["Novels1", "Classics2", "Others1"]);
    // A book in two groups stands in both.
    expect(app.screen.getAllByRole("button", { name: "Info about Emma" })).toHaveLength(2);

    await app.user.click(app.screen.getByRole("button", { name: /^Classics ?\d+$/ }));
    expect(headings()).toEqual(["Classics2"]);
    expect(app.screen.queryByRole("button", { name: "Info about Dune" })).toBeNull();
    // Selecting everything means what is in sight.
    await act(async () => getDefaultStore().set(shelfSelectionAtom, { active: true, ids: [] }));
    await app.user.click(await app.screen.findByRole("button", { name: "Select all" }));
    expect([...getDefaultStore().get(shelfSelectionAtom).ids].sort()).toEqual(["emma", "walden"]);
    await act(async () => getDefaultStore().set(shelfSelectionAtom, { active: false, ids: [] }));

    await app.user.keyboard("{Escape}");
    expect(headings()).toHaveLength(3);
    await app.user.click(app.screen.getByRole("button", { name: /^Others ?\d+$/ }));
    expect(app.screen.getAllByRole("button", { name: /^Info about/ })).toHaveLength(1);

    // Its plugin stops: the shelf is flat, and the choice waits for it.
    await act(async () => facet.dispose());
    expect(app.screen.queryAllByRole("heading", { level: 2 })).toEqual([]);
    expect(getDefaultStore().get(shelfViewAtom).group).toBe("taxonomy:subject");
  } finally {
    facet.dispose();
  }
});

test("a grouping that cannot be worked out is said, and leaves the books on a flat shelf", async () => {
  storeLibrary([row("walden", "Walden")]);
  const facet = registerShelfFacetContribution({
    ...brand("subject"),
    title: "Subject",
    provide: () => Promise.reject(new Error("no such table: subjects")),
  });
  try {
    await act(async () => getDefaultStore().set(shelfViewAtom, { ...DEFAULT_SHELF_VIEW, group: "taxonomy:subject" }));
    await app.render(<Shelf />);
    const toast = await app.screen.findByRole("status");
    expect(toast.textContent).toContain("Couldn’t group the shelf by “Subject”");
    expect(toast.textContent).not.toContain("no such table");
    expect(app.screen.getByRole("button", { name: "Info about Walden" })).toBeDefined();
  } finally {
    facet.dispose();
  }
});

test("a plugin's words stand under the books until the reader turns them off", async () => {
  storeLibrary([row("walden", "Walden"), row("emma", "Emma")]);
  const labels = registerBookLabelsContribution({
    ...brand("left"),
    title: "Time left",
    provide: () => Promise.resolve({ walden: "3 h left" }),
  });
  try {
    await app.render(
      <>
        <ShelfViewMenu />
        <Shelf />
      </>,
    );
    expect(await app.screen.findByText("3 h left")).toBeDefined();
    await app.user.click(app.screen.getByRole("button", { name: "Shelf view" }));
    const choice = app.screen.getByRole("checkbox", { name: "Time left" }) as HTMLInputElement;
    expect(choice.checked).toBe(true);
    await app.user.click(choice);
    expect(app.screen.queryByText("3 h left")).toBeNull();
    expect(getDefaultStore().get(shelfViewAtom).labels).toEqual({ "taxonomy:left": false });
  } finally {
    labels.dispose();
  }
});
