import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readingRuntime } from "../../../domain/reading-runtime";
import { emitAppEvent } from "../../../platform/app-events";
import * as libraryDb from "../../library/lib/library-db";
import type { LibraryBook, ReaderProgress } from "../../library/lib/library-types";
import type { ReadingCursor, TocEntry } from "../lib/reader-types";
import { readingTraces } from "../lib/reading-trace-runtime";
import type { ObservationClock } from "../lib/synced-position";
import { useSyncedPositionOffer } from "./useSyncedPositionOffer";

const cfi = (chapter: number, offset = 0) => `epubcfi(/6/${chapter * 2}!/4/2/1:${offset})`;
const at = (chapter: number, offset = 0): ReaderProgress => ({
  currentLocation: chapter * 10,
  totalLocations: 100,
  progressPercent: chapter * 10,
  cfi: cfi(chapter, offset),
  href: `chapter${chapter}.xhtml`,
});
const cursorAt = (chapter: number, offset = 0): ReadingCursor => ({
  anchor: cfi(chapter, offset),
  chapter: `chapter${chapter}.xhtml`,
  bookProgress: chapter / 10,
});
const toc: TocEntry[] = [1, 2, 3, 4].map((n) => ({
  id: String(n),
  href: `chapter${n}.xhtml`,
  label: `Chapter ${n}`,
  depth: 0,
  spineIndex: n,
}));

const book = (progress: ReaderProgress, observed: ObservationClock | null): LibraryBook => ({
  id: "book",
  title: "Book",
  author: "",
  format: "epub",
  fileName: "book.epub",
  mimeType: "application/epub+zip",
  fileSize: 1,
  coverStatus: "none",
  coverBlobKey: null,
  coverLocal: false,
  coverVersion: null,
  fileLocal: true,
  annotationCount: 0,
  createdAt: "2026-12-20",
  updatedAt: "2026-12-20",
  lastOpenedAt: null,
  progressPercent: progress.progressPercent,
  readingStatus: "reading",
  progress,
  progressObservedAt: observed?.at ?? null,
  progressObservedCounter: observed?.counter ?? null,
  coverUrl: null,
});

type Offer = ReturnType<typeof useSyncedPositionOffer>;

let dom: JSDOM;
let root: Root;
let globals: Map<string, PropertyDescriptor | undefined>;
let stored: LibraryBook;
let own: ObservationClock | null;
let state: Offer;
let props: { book: LibraryBook; cursor: ReadingCursor | null };
let restores: (() => void)[];

function Probe() {
  state = useSyncedPositionOffer({ ...props, toc, fixedLayout: false });
  return null;
}

const render = (next: Partial<typeof props> = {}) =>
  act(async () => {
    props = { ...props, ...next };
    root.render(<Probe />);
  });

/** A sync pull landed: the library's projections changed under the reader. */
async function synced(record: LibraryBook): Promise<void> {
  stored = record;
  await act(async () => {
    emitAppEvent("projections-invalidated", { source: "remote" });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(async () => {
  dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
  const values = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  globals = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  root = createRoot(dom.window.document.getElementById("root")!);
  // The reader opened at chapter 1, as observed at 100.
  stored = book(at(1), { at: 100, counter: 0 });
  own = null;
  const read = spyOn(libraryDb, "getBookRecord").mockImplementation(async () => stored);
  const observations = spyOn(readingTraces, "lastObservation").mockImplementation(() => own);
  restores = [() => read.mockRestore(), () => observations.mockRestore()];
  readingRuntime.begin("book", undefined, "user");
  props = { book: stored, cursor: null };
  await render();
  await render({ cursor: cursorAt(1) });
});

afterEach(async () => {
  await act(async () => root.unmount());
  readingRuntime.closed();
  for (const restore of restores) restore();
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
});

test("a newer place from another device is offered, named by its chapter, and taken only when asked", async () => {
  expect(state.prompt).toBeNull();
  await synced(book(at(3), { at: 200, counter: null }));
  expect(state.prompt).toEqual({ place: { kind: "chapter", title: "Chapter 3" } });
  // Nothing moves the reader until the reader asks.
  expect(state.restoreRequest).toBeNull();

  await act(async () => state.go());
  expect(state.prompt).toBeNull();
  expect(state.restoreRequest).toEqual({ progress: at(3), requestId: 1 });
});

test("the reader's own position coming back through the store is never offered", async () => {
  // The reader turned to chapter 2; the store noted that turn at 150.
  own = { at: 150, counter: 2 };
  await render({ cursor: cursorAt(2, 40) });
  await synced(book(at(2), { at: 150, counter: 2 }));
  expect(state.prompt).toBeNull();
  // Even after reading on: the stored place is older than the reader's turn.
  own = { at: 160, counter: 0 };
  await render({ cursor: cursorAt(4) });
  await synced(book(at(2), { at: 150, counter: 2 }));
  expect(state.prompt).toBeNull();
});

test("an older place, or one no newer than the opening, is not offered", async () => {
  await synced(book(at(3), { at: 100, counter: 0 }));
  expect(state.prompt).toBeNull();
  await synced(book(at(3), { at: 90, counter: 5 }));
  expect(state.prompt).toBeNull();
});

test("several updates keep one offer, for the latest", async () => {
  await synced(book(at(3), { at: 200, counter: 0 }));
  await synced(book(at(4), { at: 300, counter: 0 }));
  expect(state.prompt).toEqual({ place: { kind: "chapter", title: "Chapter 4" } });
  await act(async () => state.go());
  expect(state.restoreRequest?.progress).toEqual(at(4));
});

test("a newer observation of where the reader already is withdraws an older offer", async () => {
  await synced(book(at(3), { at: 200, counter: 0 }));
  expect(state.prompt).not.toBeNull();
  await synced(book(at(1), { at: 300, counter: 0 }));
  expect(state.prompt).toBeNull();
});

test("dismissing keeps the reader where it is, and the same place is not offered again", async () => {
  await synced(book(at(3), { at: 200, counter: 0 }));
  await act(async () => state.dismiss());
  expect(state.prompt).toBeNull();
  expect(state.restoreRequest).toBeNull();
  await synced(book(at(3), { at: 200, counter: 0 }));
  expect(state.prompt).toBeNull();
  // A newer one still is.
  await synced(book(at(3), { at: 250, counter: 0 }));
  expect(state.prompt).not.toBeNull();
});

test("reading on short of the place keeps the offer; reaching or passing it ends it", async () => {
  await synced(book(at(3, 10), { at: 200, counter: 0 }));
  await render({ cursor: cursorAt(2) });
  expect(state.prompt).not.toBeNull();
  await render({ cursor: cursorAt(3, 50) });
  expect(state.prompt).toBeNull();
  // Turning back does not bring it back.
  await render({ cursor: cursorAt(2) });
  expect(state.prompt).toBeNull();
});

test("closing the book ends the offer, and the next reading starts afresh", async () => {
  await synced(book(at(3), { at: 200, counter: 0 }));
  expect(state.prompt).not.toBeNull();
  await act(async () => readingRuntime.closed());
  expect(state.prompt).toBeNull();
  expect(state.restoreRequest).toBeNull();

  // Opened again where the store now says, chapter 3: nothing to offer.
  await act(async () => {
    readingRuntime.begin("book", undefined, "user");
  });
  await render({ book: stored, cursor: cursorAt(3) });
  await synced(stored);
  expect(state.prompt).toBeNull();
});

test("a failed read offers nothing and the next change reads again", async () => {
  const read = spyOn(libraryDb, "getBookRecord").mockRejectedValueOnce(new Error("database is locked"));
  await synced(book(at(3), { at: 200, counter: 0 }));
  expect(state.prompt).toBeNull();
  await synced(book(at(3), { at: 200, counter: 0 }));
  expect(state.prompt).not.toBeNull();
  expect(read).toHaveBeenCalled();
});
