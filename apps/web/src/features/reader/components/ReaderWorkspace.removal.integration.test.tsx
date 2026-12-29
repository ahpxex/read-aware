/**
 * A book removed on another device while it is open here, as the desktop app
 * runs it: the removal arrives with a sync (`installRelay`, the app's real
 * scheduler over this device's stand-in store, `installSyncDevice`), the
 * reader surface App.tsx composes keeps showing the book and offers to keep
 * it, and keeping it is the `book.restored` event the store's own command
 * commits and the scheduler pushes to the account's other devices. What the
 * event does to the store — the book back with its annotations, on every
 * device that applies it — is `crates/store` (`book_restore_tests.rs`); here
 * the store answers as it would.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { useEffect, useEffectEvent, useRef } from "react";
import type { Note, Observed } from "@/features/annotations/lib/annotation-types";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { installSyncDevice, type SyncDevice } from "@tests/helpers/sync-device";
import { installRelay, type Peer, type TestRelay } from "@tests/helpers/sync-relay";
import type { PlainEvent } from "@/platform/sync-envelope";
import type { LibraryBook } from "@/features/library";
import { libraryBooksAtom, libraryReadyAtom } from "@/features/library/state/library-store";
import { useLibraryStore } from "@/features/library/hooks/useLibraryStore";
import { useWorkspaceShell } from "@/hooks/useWorkspaceShell";
import { useReaderSession } from "../hooks/useReaderSession";
import { useReaderStandby } from "../hooks/useReaderStandby";
import { useBookRemoval } from "../hooks/useBookRemoval";
import { useReaderTextActions } from "../hooks/useReaderTextActions";
import { ReaderBookRemoved } from "./ReaderBookRemoved";
import { ReaderNoteCard } from "./ReaderNoteCard";
import { ReaderWorkspace } from "./ReaderWorkspace";

let app: AppDom;
let relay: TestRelay;
let device: SyncDevice;
let peer: Peer;

const dune = libraryBookRow("book-dune", { title: "Dune", fileLocal: false });
const FILE = "bookfile:book-dune";
const REMOVED_AT = Date.parse("2026-12-22T09:00:00Z");

/** The phone's removal of Dune, as its sync cycle pushes it. */
const removedOnThePhone: PlainEvent = {
  id: "event-phone-remove-dune",
  type: "book.removed",
  hlc: { wallMs: REMOVED_AT, counter: 0, deviceId: "device-phone" },
  payload: { bookId: dune.id },
};

/**
 * This device's store as far as these flows read it: Dune is in the library
 * until the phone's removal is applied, and back once this device commits
 * the `book.restored` that keeps it (which the outbox then holds, as the
 * native command leaves its event for the push).
 */
function storeOfDune() {
  const restores: PlainEvent[] = [];
  const removed = () => restores.length === 0 && device.applied.some((event) => event.id === removedOnThePhone.id);
  app.native
    .answer("library_load", () => (removed() ? [] : [dune]))
    .answer("library_list_collections", [])
    // Every read of the library asks what still needs its metadata read: nothing.
    .answer("library_books_needing_extraction", [])
    .answer("library_get_book", ({ id }: { id: string }) => (id === dune.id && !removed() ? dune : null))
    .answer("library_book_removal", ({ bookId }: { bookId: string }) =>
      bookId === dune.id && removed()
        ? { bookId, removedAt: new Date(REMOVED_AT).toISOString(), removedElsewhere: true }
        : null,
    )
    .answer("library_restore_book", ({ event }: { bookId: string; event: PlainEvent }) => {
      const wasRemoved = removed();
      restores.push(event);
      device.queue(event);
      return { restored: wasRemoved };
    });
  return { restores };
}

/** The phone removes Dune and its cycle rings this device. */
async function removeOnThePhone() {
  await peer.push([removedOnThePhone]);
  relay.ring();
}

let savedAbortController: PropertyDescriptor | undefined;

beforeEach(async () => {
  app = await installAppDom();
  // The reader's chrome listens with the page's own AbortSignal, as in the webview.
  savedAbortController = Object.getOwnPropertyDescriptor(globalThis, "AbortController");
  Object.defineProperty(globalThis, "AbortController", {
    configurable: true,
    writable: true,
    value: app.window.AbortController,
  });
  relay = installRelay();
  device = await installSyncDevice(app.native);
  peer = await relay.peer("reader@example.com");
  await peer.publishKeys("correct horse battery");
  const here = await relay.peer("reader@example.com", "Reader's MacBook Pro");
  await device.signedInAs(peer, here.session);
  app.native
    .answer("book_archive_open", null)
    .answer("get_blob_info", null)
    .answer("text_services_list", { lookUp: false, share: false, apps: [] })
    .answer("annotations_list", [])
    .answer("bookmarks_list", [])
    .answer("ai_chat_load", [])
    .answer("ai_chat_marks", [])
    .answer("ai_chat_book_threads", { messages: [], marks: [] })
    // What a pull that changed something re-reads besides the library.
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] })
    .answer("preferences_load_all", [])
    // The reading's time, accrued as it goes.
    .answer("reading_session_accrue", ({ bookId, localDay, localHour, deltaMs, atEpochMs }: Record<string, never>) => ({
      bookId,
      localDay,
      localHour,
      ms: deltaMs,
      startedAt: atEpochMs,
      lastAt: atEpochMs,
      progress: null,
      positionAt: null,
      positionCounter: null,
    }));
});
afterEach(async () => {
  try {
    // The book's file never lands: what the engine does with it is not these flows'.
    relay.network.inject({ path: "/v1/blobs/" }, { kind: "drop" });
    relay.network.releaseHolds();
    await device?.stop();
  } finally {
    try {
      await app.cleanup();
    } finally {
      if (savedAbortController) Object.defineProperty(globalThis, "AbortController", savedAbortController);
      relay.restore();
      getDefaultStore().set(libraryBooksAtom, []);
      getDefaultStore().set(libraryReadyAtom, false);
    }
  }
});

const ignore = () => undefined;

/**
 * The shelf's library and the reader as App.tsx composes them, opening Dune
 * once the library is read. Closing the book goes back to the shelf, where
 * the reader may keep a book standing by.
 */
function Reader() {
  // Stable, as App's controller is: the store reloads when its reporter changes.
  const library = useLibraryStore({ reportError: ignore });
  const reader = useReaderSession({
    applyOptimisticProgress: ignore,
    replaceBookInState: ignore,
    reportError: ignore,
  });
  useWorkspaceShell(!!reader.selectedBook, library.books, [], library.libraryReady);
  useReaderStandby({
    enabled: library.libraryReady && !reader.selectedBook,
    holding: reader.readerBook?.id ?? null,
    books: library.books,
    standbyBook: () => undefined,
    release: reader.dropStandby,
  });
  // Opened once, when the library is first read, as a shelf click does.
  const opened = useRef(false);
  const open = useEffectEvent((books: readonly LibraryBook[]) => {
    const book = books.find((entry) => entry.id === dune.id);
    if (opened.current || !book) return;
    opened.current = true;
    reader.openReader(book);
  });
  useEffect(() => {
    if (library.libraryReady) open(library.books);
  }, [library.libraryReady, library.books]);
  if (!reader.readerBook) return <p>The shelf</p>;
  return (
    <ReaderWorkspace
      selectedBook={reader.readerBook}
      readerSource={reader.readerSource}
      readerLoadError={reader.readerLoadError}
      isReaderLoading={reader.isReaderLoading}
      readerToc={reader.readerToc}
      currentChapterHref={reader.currentChapterHref}
      chapterNavigationRequest={reader.chapterNavigationRequest}
      annotationNavigationRequest={reader.annotationNavigationRequest}
      fractionNavigationRequest={reader.fractionNavigationRequest}
      overlayVisible={reader.overlayVisible}
      overlayOrigin={reader.overlayOrigin}
      selectedEpubProgress={reader.selectedEpubProgress}
      readerProgress={reader.readerProgress}
      currentPage={reader.currentPage}
      totalPages={reader.totalPages}
      onCloseReader={() =>
        void reader.closeReader().catch(() => {
          // Reported through reportError by the session itself, as App's handoff relies on.
        })
      }
      onRetryOpen={(next) => reader.openReader(next)}
      onReimportBook={() => undefined}
      onOpenSyncAccount={reader.openSyncAccount}
      onToggleShell={reader.toggleShell}
      onHideShell={reader.hideShell}
      onReaderPageChange={reader.handleReaderPageChange}
      onEpubProgressChange={reader.handleEpubProgressChange}
      onReaderFractionChange={reader.handleReaderFractionChange}
      onSeek={reader.handleSeek}
      onTocChange={reader.setReaderToc}
      onCurrentChapterChange={reader.setCurrentChapterHref}
      onBookReady={() => undefined}
      onChapterSelect={reader.handleChapterSelect}
      onAnnotationSelect={reader.handleAnnotationSelect}
      standby={reader.standby}
    />
  );
}

/** Opens Dune with its file still on its way from the relay: the reading has begun, the page has not. */
async function readDune() {
  await peer.putBlob(FILE, new TextEncoder().encode("the book"));
  await device.boot();
  const file = relay.network.hold({ method: "GET", path: `/v1/blobs/${encodeURIComponent(FILE)}` });
  await app.render(<Reader />);
  await file.arrived;
  await app.screen.findByRole("status", { name: "Opening book-dune.epub" });
}

const notice = () => app.screen.queryByRole("group", { name: "Removed on another device" });
const bookmarkButton = () => app.screen.getByRole("button", { name: "Bookmark this page", hidden: true });

test("a removal another device made while the book is open leaves it open, says so, and pauses new bookmarks", async () => {
  storeOfDune();
  await readDune();
  expect(notice()).toBeNull();
  expect((bookmarkButton() as HTMLButtonElement).disabled).toBe(false);

  await removeOnThePhone();

  const removed = await app.screen.findByRole("group", { name: "Removed on another device" });
  expect(removed.textContent).toContain("Highlights, notes and bookmarks wait until you keep it");
  expect(app.screen.getByRole("button", { name: "Keep on this device" })).toBeDefined();
  // Still the book being read, not the shelf.
  expect(app.screen.getByRole("status", { name: "Opening book-dune.epub" })).toBeDefined();
  expect(app.screen.queryByText("The shelf")).toBeNull();
  // A new bookmark waits, and its control says why.
  const bookmark = bookmarkButton() as HTMLButtonElement;
  expect(bookmark.disabled).toBe(true);
  expect(bookmark.getAttribute("aria-describedby")).toBeTruthy();
  expect(app.document.getElementById(bookmark.getAttribute("aria-describedby")!)?.textContent).toBe(
    "Keep this book on this device to add highlights, notes and bookmarks",
  );
});

test("keeping the book commits book.restored, which reaches the account's other devices, and the reader is whole again", async () => {
  const store = storeOfDune();
  await readDune();
  await removeOnThePhone();
  await app.screen.findByRole("group", { name: "Removed on another device" });

  await app.user.click(app.screen.getByRole("button", { name: "Keep on this device" }));

  // One event, this device's, for Dune and nothing else.
  expect(store.restores).toHaveLength(1);
  const [kept] = store.restores;
  expect(kept!.type).toBe("book.restored");
  expect(kept!.payload).toEqual({ bookId: dune.id });
  expect(kept!.aggregateType).toBe("book");
  expect(kept!.aggregateId).toBe(dune.id);
  expect(kept!.origin).toBe("user");
  // The push takes it to the relay, for the phone and every other device to apply.
  await eventually(() => expect(device.pushed.has(kept!.id)).toBe(true));

  expect(await app.screen.findByText("The book is back in your library, on all your devices.")).toBeDefined();
  await eventually(() => expect(notice()).toBeNull());
  expect((bookmarkButton() as HTMLButtonElement).disabled).toBe(false);
  // The shelf has it again.
  await eventually(() =>
    expect(
      getDefaultStore()
        .get(libraryBooksAtom)
        .map((book) => book.id),
    ).toEqual([dune.id]),
  );
});

test("closing the book without keeping it leaves it gone: the reader lets it go instead of standing by with it", async () => {
  const store = storeOfDune();
  await readDune();
  await removeOnThePhone();
  await app.screen.findByRole("group", { name: "Removed on another device" });

  await app.user.click(app.screen.getByRole("button", { name: "Back to shelf", hidden: true }));

  expect(await app.screen.findByText("The shelf")).toBeDefined();
  expect(app.screen.queryByRole("status", { name: "Opening book-dune.epub" })).toBeNull();
  expect(store.restores).toEqual([]);
  expect(getDefaultStore().get(libraryBooksAtom)).toEqual([]);
});

test("keeping fails while this device is still catching up: it says so, and Keep stays to try again", async () => {
  storeOfDune();
  await readDune();
  await removeOnThePhone();
  await app.screen.findByRole("group", { name: "Removed on another device" });
  app.native.fail("library_restore_book", "library/restore-unavailable", "projections are stale");

  await app.user.click(app.screen.getByRole("button", { name: "Keep on this device" }));

  const toast = (await app.screen.findByText("Couldn’t keep the book")).closest("[role=status]")!;
  expect(toast.textContent).toContain("still catching up with your other devices");
  expect(app.screen.queryByText(/projections are stale/)).toBeNull();
  expect(app.screen.getByRole("button", { name: "Keep on this device" })).toBeDefined();
});

test("keeping fails in a way trying again cannot fix: the notice says why in place of the action", async () => {
  storeOfDune();
  await readDune();
  await removeOnThePhone();
  await app.screen.findByRole("group", { name: "Removed on another device" });
  app.native.fail("library_restore_book", "db/error", "database disk image is malformed");

  await app.user.click(app.screen.getByRole("button", { name: "Keep on this device" }));

  const removed = await app.screen.findByRole("group", { name: "Removed on another device" });
  await eventually(() =>
    expect(removed.textContent).toContain("ReadAware had a problem reading or saving your library"),
  );
  expect(removed.textContent).not.toContain("malformed");
  expect(app.screen.queryByRole("button", { name: "Keep on this device" })).toBeNull();
});

// ── A note being written when the removal arrives ────────────────────────────

const passage = {
  text: "Fear is the mind-killer.",
  cfiRange: "epubcfi(/6/4!/4/2/1:0)",
  chapterHref: "chapter1.xhtml",
};

/** No page shows what is written. */
const noMarks = { current: null };

/**
 * The open book's note card as the reader wires it — FoliateReaderView's
 * text actions paused by ReaderWorkspace's removal, the card held — with the
 * removal notice the reader's chrome shows; the page and its engine are not
 * part of it.
 */
function NoteOnRemovedBook({ book }: { book: LibraryBook }) {
  const removal = useBookRemoval(book.id, true);
  const { handleAddNote, noteEditor } = useReaderTextActions({
    selectedBook: book,
    selection: { ...passage, anchorRect: null },
    selectionRef: { current: null },
    activeAnnotation: null,
    setActiveAnnotation: () => {},
    textUnitNavigator: { current: null, position: null },
    clearSelection: () => {},
    currentChapterHrefRef: { current: passage.chapterHref },
    marksRef: noMarks,
    marksPaused: removal.removal !== null,
  });
  return (
    <>
      {removal.removal && (
        <ReaderBookRemoved
          removedElsewhere={removal.removal.removedElsewhere}
          keeping={removal.keeping}
          failure={removal.keepFailure}
          onKeep={() => void removal.keep()}
        />
      )}
      <button type="button" onClick={handleAddNote}>
        Add note
      </button>
      <ReaderNoteCard
        key={noteEditor.draftKey}
        open={noteEditor.isOpen}
        phone={false}
        anchorRect={noteEditor.anchorRect}
        target={noteEditor.target}
        onOpenChat={() => {}}
        notes={[]}
        editingId={noteEditor.editing?.id ?? null}
        text={noteEditor.text}
        onTextChange={noteEditor.setText}
        onEdit={(note: Observed<Note> | null) => void noteEditor.edit(note)}
        onDelete={(note: Observed<Note>) => void noteEditor.remove(note)}
        onDone={() => void noteEditor.done()}
        isSaving={noteEditor.isSaving}
        doneShortcut={["⌘", "↩"]}
        held={noteEditor.held ? { onDiscard: noteEditor.discard } : null}
        marks={null}
      />
    </>
  );
}

/** The notes committed through the event log. */
const committedNotes = () =>
  (app.native.callsTo("commit_events") as Array<{ events: Array<{ type: string; payload: unknown }> }>)
    .flatMap((commit) => commit.events)
    .filter((event) => event.type.startsWith("note."));

/** The store keeps a note on Dune: the commit is accepted and the row reads back. */
function storeAcceptsNotes() {
  app.native
    .answer("commit_events", () => ({ appended: 1, applied: 1 }))
    .answer("annotation_get", ({ id }: { id: string }) => ({
      id,
      bookId: dune.id,
      type: "note",
      text: passage.text,
      content: "",
      cfiRange: passage.cfiRange,
      chapterHref: passage.chapterHref,
      createdAt: "2026-12-22T09:00:00.000Z",
      updatedAt: "2026-12-22T09:00:00.000Z",
      revision: `ann1:${"0".repeat(63)}1`,
    }));
}

/** A note on the passage, written while Dune is still in the library, then the phone's removal arriving. */
async function noteInterruptedByRemoval() {
  storeOfDune();
  storeAcceptsNotes();
  await device.boot();
  await app.render(<NoteOnRemovedBook book={{ ...dune, coverUrl: null }} />);
  await app.user.click(app.screen.getByRole("button", { name: "Add note" }));
  await app.user.type(await app.screen.findByRole("textbox", { name: "Your note" }), "Litany against fear");

  await removeOnThePhone();
  await app.screen.findByRole("group", { name: "Removed on another device" });
  return app.screen.getByRole("textbox", { name: "Your note" }) as HTMLTextAreaElement;
}

test("a note being written when the removal arrives is held, with its text, until the book is kept, and then saved", async () => {
  const field = await noteInterruptedByRemoval();
  expect(app.document.getElementById(field.getAttribute("aria-describedby")!)?.textContent).toBe(
    "The book was removed. Keep it on this device to save this note, or discard the note.",
  );

  // Closing the card (Escape, as any dismissal) does not save into a removed book, nor lose the text.
  await app.user.keyboard("{Escape}");
  expect(app.screen.getByRole("textbox", { name: "Your note" })).toBe(field);
  expect(field.value).toBe("Litany against fear");
  expect(committedNotes()).toEqual([]);
  // Another note waits too, and says why.
  await app.user.click(app.screen.getByRole("button", { name: "Add note" }));
  expect(
    await app.screen.findByText("Keep this book on this device to add highlights, notes and bookmarks"),
  ).toBeDefined();
  expect(field.value).toBe("Litany against fear");

  await app.user.click(app.screen.getByRole("button", { name: "Keep on this device" }));
  await eventually(() => expect(app.screen.queryByRole("group", { name: "Removed on another device" })).toBeNull());

  // The book is back: Done saves the held text.
  await app.user.click(app.screen.getByRole("button", { name: "Done" }));
  await eventually(() => expect(app.screen.queryByRole("textbox", { name: "Your note" })).toBeNull());
  expect(JSON.stringify(committedNotes())).toContain("Litany against fear");
});

test("a held note goes only when the reader discards it", async () => {
  await noteInterruptedByRemoval();

  await app.user.click(app.screen.getByRole("button", { name: "Discard note" }));

  expect(app.screen.queryByRole("textbox", { name: "Your note" })).toBeNull();
  expect(committedNotes()).toEqual([]);
});
