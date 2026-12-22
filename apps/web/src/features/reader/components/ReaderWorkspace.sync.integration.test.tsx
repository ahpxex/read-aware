/**
 * Opening a book whose file is not on this device, as the desktop app runs
 * it: the reader session and the reader surface App.tsx composes, the
 * library's content source asking the sync scheduler for the file, and the
 * engine fetching it from the relay — over the native shell for this
 * device's store (`installSyncDevice`) and the relay's own router
 * (`installRelay`). What the reader is told, and what they can do next,
 * follows from the relay's real answer.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { useEffect, useEffectEvent } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { installSyncDevice, type SyncDevice } from "@tests/helpers/sync-device";
import { installRelay, PEER_KDF, type Peer, type TestRelay } from "@tests/helpers/sync-relay";
import { libraryBooksAtom, type LibraryBook } from "@/features/library";
import { SyncIndicator } from "@/features/sync";
import { deriveMasterKey } from "@/platform/sync-envelope";
import { useWorkspaceShell } from "@/hooks/useWorkspaceShell";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";
import { useReaderSession } from "../hooks/useReaderSession";
import { ReaderWorkspace } from "./ReaderWorkspace";

let app: AppDom;
let relay: TestRelay;
let device: SyncDevice;
let peer: Peer;

const dune = libraryBookRow("book-dune", { title: "Dune", fileLocal: false });
const book: LibraryBook = { ...dune, coverUrl: null };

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
  // This device's own session, as the account's other devices list it.
  const here = await relay.peer("reader@example.com", "Reader's MacBook Pro");
  await device.signedInAs(peer, here.session);
  app.native
    .answer("library_get_book", ({ id }: { id: string }) => (id === dune.id ? dune : null))
    // The file is not on this device: its archive does not open, nor is
    // any navigation stored with its text.
    .answer("book_archive_open", null)
    .answer("get_blob_info", null)
    // What the selection menu offers beside the reader's own actions.
    .answer("text_services_list", { lookUp: false, share: false, apps: [] })
    // The book's chrome: no marks, no bookmarks, no conversation yet.
    .answer("annotations_list", [])
    .answer("bookmarks_list", [])
    .answer("ai_chat_load", [])
    .answer("ai_chat_marks", [])
    .answer("ai_chat_book_threads", { messages: [], marks: [] })
    // Dune stays in the library.
    .answer("library_book_removal", null);
});
// Whatever a failed test left behind, the page, the relay and the globals go back.
afterEach(async () => {
  try {
    await device?.stop();
  } finally {
    try {
      await app.cleanup();
    } finally {
      if (savedAbortController) Object.defineProperty(globalThis, "AbortController", savedAbortController);
      relay.restore();
      getDefaultStore().set(libraryBooksAtom, []);
      getDefaultStore().set(settingsOpenAtom, false);
      getDefaultStore().set(settingsSectionRequestAtom, null);
    }
  }
});

/** The reader as App.tsx composes it, opening `book` on mount. */
function Reader({ book }: { book: LibraryBook }) {
  const reader = useReaderSession({
    applyOptimisticProgress: () => undefined,
    replaceBookInState: () => undefined,
    reportError: () => undefined,
  });
  // The workspace App.tsx binds, through which the reader's actions open settings.
  useWorkspaceShell(true, [book], [], true);
  // Opened once, as a shelf click does.
  const open = useEffectEvent(() => reader.openReader(book));
  useEffect(() => open(), []);
  if (!reader.readerBook) return null;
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
      onCloseReader={() => undefined}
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
    />
  );
}

const FILE = "bookfile:book-dune";
const fileRequests = () => relay.network.exchanges({ method: "GET", path: `/v1/blobs/${encodeURIComponent(FILE)}` });

async function openFails() {
  return app.screen.findByRole("region", { name: "Could not open this book" }, { timeout: 5_000 });
}

test("a book whose file never reached the sync service asks for the file, not a retry", async () => {
  await device.boot();
  await app.render(<Reader book={book} />);

  const failure = await openFails();
  expect(failure.textContent).toContain("was not found on the sync service");
  expect(app.screen.getByRole("button", { name: "Import the file" })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
}, 15_000);

test("a file the sync service could not be reached for is asked for again on Try again", async () => {
  await device.boot();
  const back = relay.network.inject({ path: "/v1/blobs/" }, { kind: "drop" });
  await app.render(<Reader book={book} />);

  const failure = await openFails();
  expect(failure.textContent).toContain("the sync service could not be reached");
  expect(app.screen.queryByRole("button", { name: "Import the file" })).toBeNull();
  const asked = fileRequests().length;

  // The network is back: the retry asks the relay again, which has no such file.
  back();
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));

  expect((await openFails()).textContent).toContain("was not found on the sync service");
  expect(fileRequests().length).toBeGreaterThan(asked);
}, 15_000);

for (const [answered, fault] of [
  ["a network sign-in page", { kind: "sign-in-page" }],
  ["a server failure", { kind: "status", status: 503 }],
] as const) {
  test(`a file request answered by ${answered} is offered again`, async () => {
    await device.boot();
    relay.network.inject({ path: "/v1/blobs/" }, fault);
    await app.render(<Reader book={book} />);

    expect((await openFails()).textContent).toContain("the sync service could not be reached");
    expect(app.screen.getByRole("button", { name: "Try again" })).toBeDefined();
  }, 15_000);
}

test("a file request another service answers in the relay's place is said so, and the file asked for, not a retry", async () => {
  await device.boot();
  relay.network.inject({ path: "/v1/blobs/" }, { kind: "html" });
  await app.render(<Reader book={book} />);

  const failure = await openFails();
  expect(failure.textContent).toContain("another service answered in place of the sync service");
  expect(failure.textContent).not.toContain("could not be reached");
  expect(app.screen.getByRole("button", { name: "Import the file" })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
}, 15_000);

test("a device signed out from another one is sent to sign in again, not to retry", async () => {
  await device.boot();
  const signedOut = (await peer.devices()).find((entry) => entry.name === "Reader's MacBook Pro");
  await peer.signOut(signedOut!.id);
  await app.render(<Reader book={book} />);

  const failure = await openFails();
  expect(failure.textContent).toContain("Sign in to your sync account again");
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();

  // Signing in again happens on the Account page, which the action opens.
  await app.user.click(app.screen.getByRole("button", { name: "Open Account" }));
  expect(getDefaultStore().get(settingsOpenAtom)).toBe(true);
  expect(getDefaultStore().get(settingsSectionRequestAtom)).toBe("account");
}, 15_000);

test("a file sealed under another key is said to be locked with another key, and the file asked for, not a retry", async () => {
  await device.boot();
  // Another account's key: this device's passphrase cannot open these bytes.
  const foreign = deriveMasterKey("a different passphrase", "b3RoZXItc2FsdC1vdGhlci1zYWx0", PEER_KDF);
  await peer.putBlob(FILE, new TextEncoder().encode("the book"), foreign);
  await app.render(<Reader book={book} />);

  const failure = await openFails();
  expect(failure.textContent).toContain("is locked with a different key, from another account or another passphrase");
  expect(failure.textContent).not.toContain("could not be reached");
  expect(app.screen.getByRole("button", { name: "Import the file" })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(app.screen.queryByRole("button", { name: "Open settings" })).toBeNull();
}, 15_000);

test("with sync off the reader asks for the file and never asks the relay", async () => {
  await device.stop();
  await device.boot();
  await app.render(<Reader book={book} />);

  const failure = await openFails();
  expect(failure.textContent).toContain("sync is off");
  expect(app.screen.getByRole("button", { name: "Import the file" })).toBeDefined();
  expect(fileRequests()).toEqual([]);
}, 15_000);

/**
 * This device's download staging for a chunked file, as storage/blobs.rs
 * keeps it: the parts sealed so far survive a failed attempt, and the next
 * attempt of the same version resumes after them.
 */
function stageDownloads() {
  let sealed = 0;
  app.native
    .answer("blob_download_open", () => ({ token: "download-1", nextPart: sealed }))
    .answer("blob_download_append_raw", null)
    .answer("blob_download_seal_part", ({ index }: { index: number }) => {
      sealed = index + 1;
      return null;
    });
}

test("a large file downloading shows in the header, and a download cut off resumes where it stopped", async () => {
  // The header's chip, beside its label as on a desktop window.
  Object.defineProperty(app.window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  getDefaultStore().set(libraryBooksAtom, [book]);
  await peer.putChunkedBlob(FILE, [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])]);
  stageDownloads();
  await device.boot();
  const secondPart = relay.network.hold({ method: "GET", path: `/v1/blobs/${encodeURIComponent(FILE)}?part=1` });
  await app.render(
    <>
      <SyncIndicator />
      <Reader book={book} />
    </>,
  );

  // The first part is in; the second is on its way.
  await secondPart.arrived;
  await app.user.click(await app.screen.findByRole("button", { name: /Downloading/ }, { timeout: 3_000 }));
  expect(await app.screen.findByText("Downloading “Dune” (1/2)")).toBeDefined();
  // The reader, still without its file, says it is opening the book (the
  // engine's view names it by its file).
  expect(await app.screen.findByRole("status", { name: "Opening book-dune.epub" })).toBeDefined();

  // The connection drops before it arrives.
  const back = relay.network.inject({ path: "/v1/blobs/" }, { kind: "drop" });
  secondPart.release();
  await openFails();
  back();

  // Trying again fetches only the part that did not arrive.
  const parts = () => fileRequests().filter((request) => request.url.searchParams.has("part"));
  const before = parts().length;
  const retried = relay.network.hold({ method: "GET", path: `/v1/blobs/${encodeURIComponent(FILE)}?part=` });
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  await retried.arrived;
  expect(
    parts()
      .slice(before)
      .map((request) => request.url.searchParams.get("part")),
  ).toEqual(["1"]);
  // What happens once it lands is the reader engine's (desktop e2e).
  relay.network.inject({ path: "/v1/blobs/" }, { kind: "drop" });
  retried.release();
  await openFails();
}, 20_000);

/** Another device's reading of Dune, closed with its place in chapter 3. */
function readOnAnotherDevice(observedAt: number) {
  return {
    id: "event-phone-reading-1",
    type: "book.sessionRecorded",
    hlc: { wallMs: observedAt, counter: 0, deviceId: "device-phone" },
    payload: {
      bookId: "book-dune",
      ms: 600_000,
      startedAt: observedAt - 600_000,
      endedAt: observedAt,
      localDay: "2026-12-21",
      localHour: 21,
      progress: {
        observedAt,
        observedCounter: 0,
        locator: "epubcfi(/6/6!/4/2/1:0)",
        chapterHref: "chapter3.xhtml",
        currentLocation: 30,
        totalLocations: 100,
        progressPercent: 30,
      },
    },
  };
}

test("a newer place read on another device arrives with a sync and is offered, not imposed", async () => {
  // Dune was last read here in chapter 1.
  const openedAt = Date.parse("2026-12-21T20:00:00Z");
  const here = libraryBookRow("book-dune", {
    title: "Dune",
    fileLocal: false,
    progressPercent: 10,
    readingStatus: "reading",
    progress: {
      currentLocation: 10,
      totalLocations: 100,
      progressPercent: 10,
      cfi: "epubcfi(/6/2!/4/2/1:0)",
      href: "chapter1.xhtml",
    },
    progressObservedAt: openedAt,
    progressObservedCounter: 0,
  });
  // The store's projection of what the device applied: the latest observed place.
  app.native.answer("library_get_book", ({ id }: { id: string }) => {
    if (id !== here.id) return null;
    const reading = device.applied.findLast((event) => event.type === "book.sessionRecorded");
    if (!reading) return here;
    const { progress } = reading.payload as ReturnType<typeof readOnAnotherDevice>["payload"];
    return {
      ...here,
      progressPercent: progress.progressPercent,
      progress: {
        currentLocation: progress.currentLocation,
        totalLocations: progress.totalLocations,
        progressPercent: progress.progressPercent,
        cfi: progress.locator,
        href: progress.chapterHref,
      },
      progressObservedAt: progress.observedAt,
      progressObservedCounter: progress.observedCounter,
    };
  });
  // What a pull re-reads besides the book: reading time, roamed preferences.
  app.native.answer("reading_time_load", { totals: [], daily: [], hourly: [] }).answer("preferences_load_all", []);
  await peer.putBlob(FILE, new TextEncoder().encode("the book"));
  await device.boot();
  // A large book still on its way: the reading has begun, the page has not.
  const file = relay.network.hold({ method: "GET", path: `/v1/blobs/${encodeURIComponent(FILE)}` });
  await app.render(<Reader book={{ ...here, coverUrl: null }} />);
  await file.arrived;
  expect(app.screen.queryByRole("group", { name: "Reading position from another device" })).toBeNull();

  // The phone read on to chapter 3 an hour later, and its cycle rings this device.
  await peer.push([readOnAnotherDevice(openedAt + 3_600_000)]);
  relay.ring();

  const offer = await app.screen.findByRole(
    "group",
    { name: "Reading position from another device" },
    { timeout: 5_000 },
  );
  expect(offer.textContent).toContain("Another device left off");
  // Staying is the reader's choice, and the offer goes.
  await app.user.click(app.screen.getByRole("button", { name: "Stay here" }));
  expect(app.screen.queryByRole("group", { name: "Reading position from another device" })).toBeNull();

  relay.network.inject({ path: "/v1/blobs/" }, { kind: "drop" });
  file.release();
  await openFails();
}, 20_000);
