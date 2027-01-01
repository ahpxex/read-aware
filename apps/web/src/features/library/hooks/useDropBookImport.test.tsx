/**
 * Books dropped on the window as the desktop app takes them: `useDropBookImport`
 * over the library controller's import pipeline and the shelf it lands on
 * (`LibraryWorkspace`), wired the way `App` wires them. Only the native store
 * answers: the shelf's read (`library_load`, `library_list_collections`) and
 * the import (`library_begin_import`, `put_blob`, `library_import`,
 * `library_get_book`, `library_finish_import`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { eventually } from "@tests/helpers/eventually";
import { PageContext } from "@/state/page";
import { activeCollectionAtom, shelfSelectionAtom } from "@/state/ui";
import { BOOK_DRAG_TYPE } from "@/features/shelf/lib/book-drag";
import { LibraryWorkspace } from "../components/LibraryWorkspace";
import type { LibraryBookRow } from "../lib/library-types";
import {
  importingCountAtom,
  libraryBooksAtom,
  libraryCollectionsAtom,
  libraryLoadFailureAtom,
  libraryReadyAtom,
  pendingImportsAtom,
} from "../state/library-store";
import { ShelfSourceContext } from "../state/shelf-source";
import { useDropBookImport } from "./useDropBookImport";
import { useLibraryController } from "./useLibraryController";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // The shelf's projection is the app's module state: each test starts from a shelf never read.
  const store = getDefaultStore();
  store.set(libraryBooksAtom, [], "system");
  store.set(libraryCollectionsAtom, [], "system");
  store.set(libraryReadyAtom, false);
  store.set(libraryLoadFailureAtom, null);
  store.set(pendingImportsAtom, []);
  store.set(importingCountAtom, 0);
  store.set(activeCollectionAtom, null);
  store.set(shelfSelectionAtom, { active: false, ids: [] });
});
afterEach(() => app.cleanup());

/** The shelf with the window's drop import, as `App` wires them. */
function DroppingShelf() {
  const library = useLibraryController();
  const dragActive = useDropBookImport(library.importSources, library.reportError);
  return (
    <>
      {dragActive && <p>Drop books here to import</p>}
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
    </>
  );
}

const walden = new File([new Uint8Array([80, 75, 3, 4])], "walden.epub", { type: "application/epub+zip" });

/** A `books` row as the store serves it once the import committed. */
function importedRow(id: string): LibraryBookRow {
  return libraryBookRow(id, {
    title: "Walden",
    author: "Henry David Thoreau",
    fileName: walden.name,
    mimeType: walden.type,
    fileSize: walden.size,
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T10:00:00.000Z",
  });
}

/** The store takes an import: staged, committed, then read back by its id. */
function storeImports() {
  app.native.answer("library_begin_import", null);
  app.native.answer("put_blob", {
    sha256: "8dcc7e601606217f3b754766511182a916b17e9a26a94c9d887104eba92e9bb2",
    byteSize: walden.size,
  });
  app.native.answer("library_import", ({ request }: { request: { bookId: string } }) => ({
    status: "imported",
    book: importedRow(request.bookId),
    cover: "none",
    metadataDeferred: false,
    events: [],
  }));
  app.native.answer("library_get_book", ({ id }: { id: string }) => importedRow(id));
  app.native.answer("library_finish_import", null);
}

type Transfer = { types: string[]; files: File[]; items: unknown[]; dropEffect?: string };
const carrying = (...files: File[]): Transfer => ({ types: ["Files"], files, items: [] });

/** One drag event over the window or an element in it; returns whether the app took it from the webview. */
async function drag(type: string, transfer: Transfer | null, target: EventTarget = app.window) {
  const event = new app.window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: transfer });
  await act(async () => void target.dispatchEvent(event));
  return event.defaultPrevented;
}

/** An OS file drop on the window, as the webview delivers it. */
async function drop(...files: File[]) {
  for (const type of ["dragenter", "dragover", "drop"]) await drag(type, carrying(...files));
}

/** The store's shelf, with these books on it. */
function storeShelf(...rows: LibraryBookRow[]) {
  app.native.answer("library_load", rows);
  app.native.answer("library_list_collections", []);
  app.native.answer("library_books_needing_extraction", []);
}
const overlay = () => app.screen.queryByText("Drop books here to import") !== null;
/** The placeholders of books being imported: skeletons, hidden from assistive technology. */
const placeholders = () => app.screen.queryAllByRole("status", { name: "Loading", hidden: true }).length > 0;

test("a book dropped while the library is first read is imported once the read lands, and stays on the shelf", async () => {
  let answerRead!: (rows: LibraryBookRow[]) => void;
  app.native.answer("library_load", () => new Promise<LibraryBookRow[]>((resolve) => (answerRead = resolve)));
  app.native.answer("library_list_collections", []);
  // Every full read asks which books still owe the file metadata extraction (book-enrichment.ts).
  app.native.answer("library_books_needing_extraction", []);
  storeImports();
  await app.render(<DroppingShelf />);
  await eventually(() => expect(app.native.callsTo("library_load")).toHaveLength(1));

  await drop(walden);
  await new Promise((resolve) => setTimeout(resolve, 20));
  // The import compares against the shelf, which is not read yet: it waits.
  expect(app.native.callsTo("library_begin_import")).toEqual([]);

  // The read the shelf started before the drop: the store had no books then.
  await act(async () => answerRead([]));

  expect(await app.screen.findByRole("button", { name: "Info about Walden" })).toBeDefined();
  expect(app.native.callsTo("library_import")).toHaveLength(1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(app.screen.getByRole("button", { name: "Info about Walden" })).toBeDefined();
});

test("a book dropped on a library the store cannot read is not imported, and says why", async () => {
  app.native.fail("library_load", "db/locked", "database is locked");
  app.native.answer("library_list_collections", []);
  await app.render(<DroppingShelf />);
  await app.screen.findByRole("alert");

  await drop(walden);

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("The dropped books weren’t imported because your library couldn’t be read.");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expect(app.native.callsTo("library_begin_import")).toEqual([]);
});

test("the drop overlay shows while files hover the window, across what it holds, and goes when they leave", async () => {
  storeShelf();
  await app.render(<DroppingShelf />);
  const invitation = await app.screen.findByText("Import your first book");
  expect(overlay()).toBe(false);

  await drag("dragenter", carrying(walden));
  expect(overlay()).toBe(true);
  // Onto an element: it is entered before the window is left.
  await drag("dragenter", carrying(walden), invitation);
  await drag("dragleave", carrying(walden));
  expect(overlay()).toBe(true);
  await drag("dragleave", carrying(walden), invitation);
  expect(overlay()).toBe(false);
  // One leave too many (a drag that began inside) does not hide the next drag.
  await drag("dragleave", carrying(walden));
  await drag("dragenter", carrying(walden));
  expect(overlay()).toBe(true);
  await drag("drop", carrying());
  expect(overlay()).toBe(false);
});

test("only files are taken from the webview: selected text and the shelf's own books are not", async () => {
  storeShelf();
  await app.render(<DroppingShelf />);
  await app.screen.findByText("Import your first book");
  const files = carrying(walden);
  expect(await drag("dragover", files)).toBe(true);
  expect(files.dropEffect).toBe("copy");

  const text: Transfer = { types: ["text/plain"], files: [], items: [] };
  // WebKit tags a dragged cover with "Files" too.
  const cover: Transfer = { types: ["Files", BOOK_DRAG_TYPE], files: [walden], items: [] };
  for (const transfer of [text, cover, null]) {
    for (const type of ["dragenter", "dragover", "drop"]) {
      expect(await drag(type, transfer)).toBe(false);
      expect(overlay()).toBe(false);
    }
  }
  expect(app.native.callsTo("library_begin_import")).toEqual([]);
});

test("over a plugin's own drop target the overlay gives way, and comes back past it", async () => {
  storeShelf();
  await app.render(
    <>
      <DroppingShelf />
      <div data-plugin-file-drop="">
        <p>Drop a backup</p>
      </div>
    </>,
  );
  await app.screen.findByText("Import your first book");
  await drag("dragenter", carrying(walden));
  expect(overlay()).toBe(true);
  await drag("dragenter", carrying(walden), app.screen.getByText("Drop a backup"));
  expect(overlay()).toBe(false);
  await drag("dragenter", carrying(walden));
  expect(overlay()).toBe(true);

  // Dropped on the target, which keeps the drop to itself: the overlay still clears.
  const target = app.screen.getByText("Drop a backup");
  target.addEventListener("drop", (event) => event.stopPropagation());
  await drag("drop", carrying(walden), target);
  expect(overlay()).toBe(false);
  expect(app.native.callsTo("library_begin_import")).toEqual([]);
});

/** Holds the store's import until the test lets it land. */
function heldImport() {
  storeImports();
  const held = Promise.withResolvers<void>();
  app.native.answer("library_import", async ({ request }: { request: { bookId: string } }) => {
    await held.promise;
    return {
      status: "imported",
      book: importedRow(request.bookId),
      cover: "none",
      metadataDeferred: false,
      events: [],
    };
  });
  return () => act(async () => held.resolve());
}

test("a first book being imported takes its place on the shelf at once", async () => {
  storeShelf();
  const land = heldImport();
  await app.render(<DroppingShelf />);
  await app.screen.findByText("Import your first book");
  expect(placeholders()).toBe(false);
  await drop(walden);
  await eventually(() => expect(app.native.callsTo("library_import")).toHaveLength(1));
  expect(placeholders()).toBe(true);
  expect(app.screen.queryByText("Import your first book") === null).toBe(true);
  await land();
  await app.screen.findByRole("button", { name: "Info about Walden" });
  expect(placeholders()).toBe(false);
});

test("among other books a placeholder waits: a quick import never flashes one", async () => {
  storeShelf(libraryBookRow("emma", { title: "Emma", author: "Jane Austen" }));
  const land = heldImport();
  await app.render(<DroppingShelf />);
  await app.screen.findByRole("button", { name: "Info about Emma" });
  await drop(walden);
  await eventually(() => expect(app.native.callsTo("library_import")).toHaveLength(1));
  expect(placeholders()).toBe(false);
  // The import is slow after all.
  await eventually(() => expect(placeholders()).toBe(true));
  await land();
  await app.screen.findByRole("button", { name: "Info about Walden" });
  expect(placeholders()).toBe(false);
});

/** A book already on the shelf from the file `name`. */
const shelved = (title: string, name: string) =>
  libraryBookRow(title.toLowerCase(), { title, author: "", fileName: name, fileSize: walden.size });

test("dropped books already in the library are named or counted, next to what was new", async () => {
  storeShelf(shelved("Emma", "emma.epub"), shelved("Persuasion", "persuasion.epub"));
  storeImports();
  await app.render(<DroppingShelf />);
  await app.screen.findByRole("button", { name: "Info about Emma" });
  const file = (name: string) => new File([new Uint8Array([80, 75, 3, 4])], name, { type: walden.type });
  const notice = async () => (await app.screen.findAllByRole("status")).at(-1)!.textContent;

  await drop(file("emma.epub"));
  expect(await notice()).toContain("“Emma” is already in your library.");
  expect(await notice()).not.toContain("Imported");
  expect(app.native.callsTo("library_import")).toEqual([]);

  await drop(walden, file("emma.epub"), file("persuasion.epub"));
  await app.screen.findByRole("button", { name: "Info about Walden" });
  await eventually(async () =>
    expect(app.screen.getAllByRole("status").at(-1)!.textContent).toContain(
      "Skipped 2 books already in your library. Imported 1 new book.",
    ),
  );
});

test("new books alone need no notice: the shelf shows them", async () => {
  storeShelf();
  storeImports();
  await app.render(<DroppingShelf />);
  await app.screen.findByText("Import your first book");
  await drop(walden);
  await app.screen.findByRole("button", { name: "Info about Walden" });
  expect(app.screen.queryAllByRole("status")).toHaveLength(0);
});

test("one file that can't be imported says why; several say which, and the rest still land", async () => {
  storeShelf();
  storeImports();
  await app.render(<DroppingShelf />);
  await app.screen.findByText("Import your first book");
  const imports = app.native;
  const refuse = (...names: string[]) =>
    imports.answer("library_import", ({ request }: { request: { bookId: string; fileName: string } }) => {
      if (names.includes(request.fileName)) throw { code: "fs/no-space", message: "ENOSPC" };
      return {
        status: "imported",
        book: importedRow(request.bookId),
        cover: "none",
        metadataDeferred: false,
        events: [],
      };
    });
  const file = (name: string) => new File([new Uint8Array([80, 75, 3, 4])], name, { type: walden.type });

  refuse("emma.epub");
  await drop(file("emma.epub"));
  const alone = (await app.screen.findByRole("status")).textContent!;
  expect(alone).not.toContain("ENOSPC");
  expect(alone).not.toContain("Some books weren’t imported");
  // Nothing landed and nothing is on its way: the shelf is empty again.
  expect(await app.screen.findByText("Import your first book")).toBeDefined();

  refuse("emma.epub", "persuasion.epub");
  await drop(file("emma.epub"), walden, file("persuasion.epub"));
  await app.screen.findByRole("button", { name: "Info about Walden" });
  await eventually(() =>
    expect(app.screen.getAllByRole("status").at(-1)!.textContent).toContain(
      "2 books couldn’t be imported, including “emma.epub”.",
    ),
  );
});
