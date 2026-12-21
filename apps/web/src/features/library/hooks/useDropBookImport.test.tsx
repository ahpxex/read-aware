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
import { eventually } from "@tests/helpers/eventually";
import { activeCollectionAtom, shelfSelectionAtom } from "@/state/ui";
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
  useDropBookImport(library.importSources, library.reportError);
  return (
    <LibraryWorkspace
      isReady={library.libraryReady}
      loadFailure={library.loadFailure}
      onRetryLoad={library.retryLoad}
      books={library.books}
      pendingBooks={library.pendingBooks}
      collections={library.collections}
      importingCount={library.importingCount}
      onImport={library.openImportPicker}
      onOpenBook={() => {}}
      onRemoveBook={library.handleRemoveBook}
      onToggleStar={library.handleToggleStar}
      onUpdateBookMetadata={library.handleUpdateBookMetadata}
      onBulkRemove={library.handleRemoveMany}
      onCreateCollection={library.handleCreateCollection}
      onRenameCollection={library.handleRenameCollection}
      onOpenCollection={library.handleOpenCollection}
      onDeleteCollection={library.handleDeleteCollection}
      onSetBooksCollection={library.handleSetBooksCollection}
    />
  );
}

const walden = new File([new Uint8Array([80, 75, 3, 4])], "walden.epub", { type: "application/epub+zip" });

/** A `books` row as the store serves it once the import committed. */
function importedRow(id: string): LibraryBookRow {
  return {
    id,
    title: "Walden",
    author: "Henry David Thoreau",
    format: "epub",
    fileName: walden.name,
    mimeType: walden.type,
    fileSize: walden.size,
    metadataStatus: "settled",
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    coverVersion: null,
    shownCover: null,
    fileLocal: true,
    annotationCount: 0,
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T10:00:00.000Z",
    lastOpenedAt: null,
    progressPercent: 0,
    readingStatus: "unread",
    progress: null,
  };
}

/** The store takes an import: staged, committed, then read back by its id. */
function storeImports() {
  app.native.answer("library_begin_import", null);
  app.native.answer("put_blob", { created: true });
  app.native.answer("library_import", { status: "imported", cover: "none", metadataDeferred: false, events: [] });
  app.native.answer("library_get_book", ({ id }: { id: string }) => importedRow(id));
  app.native.answer("library_finish_import", null);
}

/** An OS file drop on the window, as the webview delivers it. */
async function drop(file: File) {
  const transfer = { types: ["Files"], files: [file], items: [] };
  for (const type of ["dragenter", "dragover", "drop"]) {
    const event = new app.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    await act(async () => void app.window.dispatchEvent(event));
  }
}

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
  expect(toast.textContent).toContain("The dropped books weren't imported because your library couldn't be read.");
  expect(toast.textContent).toContain("The local database is busy. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expect(app.native.callsTo("library_begin_import")).toEqual([]);
});
