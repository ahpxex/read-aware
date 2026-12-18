/** Native adapter for the shared, versioned derived-text repository. */
import { provideCapturedText } from "../../../domain/book-context-sources";
import {
  AppError,
  type BookTextLocation,
  type BookTextRange,
  type BookTextSnapshot,
  type ChapterHit,
  type ChapterLayout,
  type ReadingTextQuote,
} from "@read-aware/core";
import { createTextTaskHistory } from "./book-text-history-storage";
import { readingRuntime } from "../../../domain/reading-runtime";
import { emitAppEvent, onAppEvent } from "../../../platform/app-events";
import { actorFromEvent, type DomainActor } from "../../../platform/domain-actor";
import { getDesktopBlobInfo } from "../../../platform/blob-store";
import { localKV } from "../../../platform/local-store";
import { createLogger } from "../../../platform/logger";
import { chapterMapFor, loadContentNavigation, type FoliateBook } from "../../reader/lib/foliate-engine";
import { provideStoredNavigation, withBookContent } from "./book-content-source";
import { getBookRecord, getStoredBookFile } from "./library-db";
import { locateBookRange } from "./book-range";
import { sectionTextRange } from "./book-text-layout";
import { BookTextRepository, type BookTextIndex, type CapturedGeneration } from "./book-text-repository";
import { createNativeBookTextStorage, type BookTextSearchInput } from "./book-text-storage";
import { getVirtualTextSource, forgetVirtualTextSource } from "./virtual-text-source";
import { BookTextTaskOwner } from "./book-text-tasks";
import { getRemoteBlobFetchConditions } from "../../../platform/sync/sync-scheduler";
import type { ChapterMeta } from "./book-text-record";
export type { ChapterMeta, ExtractedChapter, NavigationItem } from "./book-text-record";
export type { BookTextIndex, CapturedGeneration } from "./book-text-repository";

const log = createLogger("book-text");

// MessageChannel avoids background WebKit timer throttling between sections.
const yieldToUi = (() => {
  const channel = new MessageChannel();
  const waiters: (() => void)[] = [];
  channel.port1.onmessage = () => waiters.shift()?.();
  return () =>
    new Promise<void>((resolve) => {
      waiters.push(resolve);
      channel.port2.postMessage(null);
    });
})();

const repository = new BookTextRepository({
  retrievalConditions: getRemoteBlobFetchConditions,
  source: async (bookId, fetchMissing) => {
    const book = await getBookRecord(bookId);
    if (!book) throw new AppError("library/book-not-found", "Book is not in the library");
    if (book.format === "virtual") return getVirtualTextSource(bookId, fetchMissing);
    let info = await getDesktopBlobInfo(`bookfile:${bookId}`);
    if (!info?.sha256 && fetchMissing) {
      if (!(await getStoredBookFile(book)))
        throw new AppError("library/content-unavailable", "Book source is missing locally and could not be retrieved");
      info = await getDesktopBlobInfo(`bookfile:${bookId}`);
    }
    return { format: book.format, contentVersion: info?.sha256 ? `sha256:${info.sha256}` : null };
  },
  storage: createNativeBookTextStorage(),
  content: (bookId, version, signal, read) =>
    withBookContent(bookId, version, signal, async ({ book }) => read(book, await chapterMapFor(book))),
  yieldToReader: async (signal, waiting) => {
    while (readingRuntime.readerDemandDelay > 0) {
      signal.throwIfAborted();
      waiting?.(true);
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", abort);
          resolve();
        }, readingRuntime.readerDemandDelay);
        signal.addEventListener("abort", abort, { once: true });
      });
    }
    signal.throwIfAborted();
    waiting?.(false);
    await yieldToUi();
    signal.throwIfAborted();
  },
  warn: (message, error) => log.warn(message, error),
  changed: (bookId, actor) => emitAppEvent("book-text-changed", { bookId }, actor),
});

onAppEvent("book-removed", (event) => {
  const { bookId } = event;
  forgetVirtualTextSource(bookId);
  void repository
    .remove(bookId, actorFromEvent(event))
    .catch((error) => log.warn("Removed book text cleanup failed", error));
});

/**
 * Before format 11 a small copy of each book's stored navigation was kept in
 * the device-local store; the navigation is now read from the book's text
 * itself. The copies are dropped once, on the first navigation read.
 */
const RETIRED_NAVIGATION_PREFIX = "read-aware-book-navigation:";
let navigationCopiesRetired = false;
function retireNavigationCopies(): void {
  if (navigationCopiesRetired) return;
  navigationCopiesRetired = true;
  for (const suffix of Object.keys(localKV.entries(RETIRED_NAVIGATION_PREFIX)))
    localKV
      .removeItemAsync(RETIRED_NAVIGATION_PREFIX + suffix, "system")
      .catch((error: unknown) => log.warn("Dropping a retired navigation copy failed", error));
}

export const getBookTextSnapshot = (bookId: string): Promise<BookTextSnapshot> => repository.snapshot(bookId);
export const createBookTextTaskOwner = (
  lifetime?: AbortSignal,
  origin: import("../../../platform/domain-actor").DomainActor = "user",
  trackCleanup?: (work: Promise<void>) => void,
) =>
  new BookTextTaskOwner(
    repository,
    (message, error) => log.warn(message, error),
    lifetime,
    createTextTaskHistory(origin, trackCleanup),
  );
export const getDigestChapterSource = (
  bookId: string,
  index: number,
  version: string,
  signal?: AbortSignal,
  origin?: DomainActor,
) => repository.chapter(bookId, index, version, signal, origin);

/** The current source's chapters, extracting the text first when needed (a PDF is not waited for). */
export async function getBookTextChapters(bookId: string, origin?: DomainActor): Promise<readonly ChapterMeta[]> {
  return (await repository.ensure(bookId, false, origin))?.chapters ?? [];
}
/** The published chapters, without starting an extraction; null when there are none. */
export const getPersistedBookTextIndex = (bookId: string): Promise<BookTextIndex | null> =>
  repository.persisted(bookId);
/** The chapters of a generation a caller captured, or what became of it. */
export const getBookTextGeneration = (bookId: string, generation: string): Promise<CapturedGeneration> =>
  repository.generation(bookId, generation);
/** One chapter's text and layout, as asked; undefined when the book has no such chapter. */
export const readBookTextChapter = (
  bookId: string,
  chapterIndex: number,
  want: { text: boolean; layout: boolean },
  origin?: DomainActor,
): Promise<{ meta: ChapterMeta; text?: string; layout?: ChapterLayout } | undefined> =>
  repository.readChapter(bookId, chapterIndex, want, origin);
/** Search one book's chapters, extracting them first when needed. */
export const searchBookTextChapters = (
  bookId: string,
  input: BookTextSearchInput,
  signal?: AbortSignal,
  origin?: DomainActor,
): Promise<ChapterHit[]> => repository.search(bookId, input, signal, origin);
/** Search a book's published chapters, if it has any. */
export const searchPersistedBookText = (
  bookId: string,
  input: BookTextSearchInput,
  signal?: AbortSignal,
): Promise<ChapterHit[]> => repository.searchPersisted(bookId, input, signal);

/**
 * Where a reader CFI (a viewport or a selection) lies in the book's extracted
 * text. Null when the text is not ready or this content cannot place the CFI.
 */
export async function locateBookText(
  bookId: string,
  target: { cfi: string; textQuote?: ReadingTextQuote },
  signal?: AbortSignal,
  origin?: DomainActor,
): Promise<BookTextLocation | null> {
  return repository.locate(
    bookId,
    undefined,
    async (version) => {
      signal?.throwIfAborted();
      return locateBookRange(bookId, version, target, signal);
    },
    origin,
  );
}
/**
 * The reader locations of a range [start, end) of a chapter's extracted text:
 * one versioned range per source document it runs through, in reading order.
 * The inverse of `locateBookText`. Empty when the text is not ready or the
 * range holds no text.
 */
export async function rangesOfBookText(
  bookId: string,
  range: { chapterIndex: number; start: number; end: number },
  signal?: AbortSignal,
  origin?: DomainActor,
): Promise<BookTextRange[]> {
  const found = await repository.sectionSpans(bookId, range, origin);
  signal?.throwIfAborted();
  if (!found?.spans.length) return [];
  const { contentVersion, spans } = found;
  return withBookContent(bookId, contentVersion, signal, async ({ book }) => {
    const { contentCFI } = await loadContentNavigation();
    const ranges: BookTextRange[] = [];
    for (const span of spans) {
      const section = book.sections?.[span.sectionIndex];
      if (section?.createDocument) {
        const doc = await section.createDocument();
        signal?.throwIfAborted();
        const located = doc.body && sectionTextRange(doc.body, span.start, span.end);
        if (located) ranges.push({ bookId, contentVersion, cfi: contentCFI(book, span.sectionIndex, located) });
      } else if (section?.getText) {
        // A text section's location is its page; the quote says where on it.
        const exact = (await section.getText(signal)).slice(span.start, span.end);
        if (exact.trim())
          ranges.push({ bookId, contentVersion, cfi: contentCFI(book, span.sectionIndex), textQuote: { exact } });
      }
    }
    return ranges;
  });
}
export const getPersistedBookNavigation = (bookId: string) => {
  retireNavigationCopies();
  return repository.persistedNavigation(bookId);
};
// Every preparation of a book restores the navigation stored with its text.
provideStoredNavigation(getPersistedBookNavigation);
// A context snapshot's chapter fence reads the generation it captured.
provideCapturedText(getBookTextGeneration);
// Borrow the active parser with its registered version, never attach a new hash to an old parser.
export const ensureBookTextExtracted = async (
  bookId: string,
  preopened?: FoliateBook,
  origin?: DomainActor,
): Promise<readonly ChapterMeta[]> => (await repository.ensure(bookId, !!preopened, origin))?.chapters ?? [];
export async function deleteBookText(bookIds: string[]): Promise<void> {
  for (const bookId of bookIds) await repository.remove(bookId);
}
