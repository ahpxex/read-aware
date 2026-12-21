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
    .answer("ai_chat_load", []);
});
afterEach(async () => {
  await device?.stop();
  await app.cleanup();
  if (savedAbortController) Object.defineProperty(globalThis, "AbortController", savedAbortController);
  relay.restore();
  getDefaultStore().set(libraryBooksAtom, []);
});

/** The reader as App.tsx composes it, opening `book` on mount. */
function Reader({ book }: { book: LibraryBook }) {
  const reader = useReaderSession({
    applyOptimisticProgress: () => undefined,
    replaceBookInState: () => undefined,
    reportError: () => undefined,
  });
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
      onOpenSyncSettings={reader.openSyncSettings}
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
const fileRequests = () => relay.requestsTo({ method: "GET", path: `/v1/blobs/${encodeURIComponent(FILE)}` });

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
  const back = relay.fault({ path: "/v1/blobs/" }, "offline");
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
  ["a network sign-in page", "html"],
  ["a server failure", { status: 503 }],
] as const) {
  test(`a file request answered by ${answered} is offered again`, async () => {
    await device.boot();
    relay.fault({ path: "/v1/blobs/" }, fault);
    await app.render(<Reader book={book} />);

    expect((await openFails()).textContent).toContain("the sync service could not be reached");
    expect(app.screen.getByRole("button", { name: "Try again" })).toBeDefined();
  }, 15_000);
}

test("a device signed out from another one is sent to sign in again, not to retry", async () => {
  await device.boot();
  const signedOut = (await peer.devices()).find((entry) => entry.name === "Reader's MacBook Pro");
  await peer.signOut(signedOut!.id);
  await app.render(<Reader book={book} />);

  const failure = await openFails();
  expect(failure.textContent).toContain("Sign in to your sync account again");
  expect(app.screen.getByRole("button", { name: "Open settings" })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
}, 15_000);

test("a file sealed under another key is said to be undecryptable, not unreachable", async () => {
  await device.boot();
  // Another account's key: this device's passphrase cannot open these bytes.
  const foreign = deriveMasterKey("a different passphrase", "b3RoZXItc2FsdC1vdGhlci1zYWx0", PEER_KDF);
  await peer.putBlob(FILE, new TextEncoder().encode("the book"), foreign);
  await app.render(<Reader book={book} />);

  const failure = await openFails();
  expect(failure.textContent).toContain("couldn't be decrypted with this device's sync passphrase");
  expect(app.screen.getByRole("button", { name: "Open settings" })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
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
  const secondPart = relay.hold({ method: "GET", path: `/v1/blobs/${encodeURIComponent(FILE)}?part=1` });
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
  const back = relay.fault({ path: "/v1/blobs/" }, "offline");
  secondPart.release();
  await openFails();
  back();

  // Trying again fetches only the part that did not arrive.
  const parts = () => fileRequests().filter((request) => request.path.includes("part="));
  const before = parts().length;
  const retried = relay.hold({ method: "GET", path: `/v1/blobs/${encodeURIComponent(FILE)}?part=` });
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  await retried.arrived;
  expect(
    parts()
      .slice(before)
      .map((request) => new URL(request.path, "https://relay").searchParams.get("part")),
  ).toEqual(["1"]);
  // What happens once it lands is the reader engine's (desktop e2e).
  relay.fault({ path: "/v1/blobs/" }, "offline");
  retried.release();
  await openFails();
}, 20_000);
