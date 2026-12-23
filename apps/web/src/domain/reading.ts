import { actorOrigin, type DomainActor } from "../platform/domain-actor";
import type { DomainActorOwners } from "./actor-owners";
/** Reading domain - reading lifecycle, progress projections, and time. */
import type {
  BookStats,
  StatsOverview,
  ReadingTarget,
  ReadingSessionSnapshot,
  ReadingSessionGuard,
  ReadingNavigationReceipt,
} from "@read-aware/core";
import { readingRuntime } from "./reading-runtime";
import { readingEmphasis, agentEmphasisOwner } from "./reading-emphasis";
import { queryReadingTime, readingTimeObserver } from "./reading-time";
import { queryReadingInsights } from "./reading-insights";
import {
  getBookRecord,
  getBookRecords,
  listLibraryBooks,
  setLibraryBookFinished,
} from "../features/library/lib/library-db";
import type { LibraryBook } from "../features/library/lib/library-types";
import { loadReadingStatsStore, type BookReadingStats } from "../features/reader/lib/reading-stats";
import { announceBooksChanged } from "./library-announcements";
import { READING_EVENTS, domainSubscribe, type DomainEventSubscribe } from "./events";

function toBookStats(book: LibraryBook, time: BookReadingStats | undefined): BookStats {
  return {
    bookId: book.id,
    progressPercent: book.progressPercent ?? 0,
    status: book.readingStatus,
    locator: book.progress?.cfi ?? book.progress?.href ?? undefined,
    chapterHref: book.progress?.href ?? undefined,
    currentLocation: book.progress?.currentLocation,
    totalLocations: book.progress?.totalLocations,
    totalMs: time?.totalMs ?? 0,
    firstReadAt: time?.firstStartedAt != null ? new Date(time.firstStartedAt).toISOString() : undefined,
    lastReadAt: time?.lastReadAt != null ? new Date(time.lastReadAt).toISOString() : undefined,
    daily: { ...time?.daily },
  };
}

export type ReadingQueries = {
  emphasis(): Promise<import("@read-aware/core").ReadingEmphasisSnapshot[]>;
  session(): Promise<ReadingSessionSnapshot>;
  stats: {
    time(query?: import("@read-aware/core").ReadingTimeQuery): Promise<import("@read-aware/core").ReadingTimeSnapshot>;
    insights(
      query?: import("@read-aware/core").ReadingInsightsQuery,
    ): Promise<import("@read-aware/core").ReadingInsights>;
    forBook(bookId: string): Promise<BookStats | null>;
    list(): Promise<BookStats[]>;
    overview(): Promise<StatsOverview>;
  };
};

export type ReadingCommands = {
  putEmphasis(
    input: import("@read-aware/core").ReadingEmphasisWrite,
    signal?: AbortSignal,
    guard?: ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingEmphasisReceipt>;
  removeEmphasis(
    input: import("@read-aware/core").ReadingEmphasisRef,
    signal?: AbortSignal,
    guard?: ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingEmphasisRemoval>;
  selectRange(
    range: import("@read-aware/core").BookTextRange,
    signal?: AbortSignal,
    guard?: ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingSelectionReceipt>;
  clearSelection(
    expectedId: string,
    signal?: AbortSignal,
    guard?: ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingSelectionReceipt>;
  setControls(
    visible: boolean,
    signal?: AbortSignal,
    guard?: ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingControlsReceipt>;
  configureMode(
    input: import("@read-aware/core").ReadingModeConfiguration,
    signal?: AbortSignal,
    guard?: ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingModeReceipt>;
  returnToMode(signal?: AbortSignal, guard?: ReadingSessionGuard): Promise<ReadingNavigationReceipt>;
  stepMode(
    direction: "next" | "previous",
    signal?: AbortSignal,
    guard?: ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingModeStepReceipt>;
  controlPlayback(
    action: "start" | "stop",
    signal?: AbortSignal,
    guard?: ReadingSessionGuard,
  ): Promise<import("@read-aware/core").ReadingPlaybackReceipt>;
  setFinished(bookId: string, finished: boolean): Promise<void>;
  openBook(bookId: string, signal?: AbortSignal): Promise<ReadingNavigationReceipt>;
  goTo(target: ReadingTarget, signal?: AbortSignal): Promise<ReadingNavigationReceipt>;
  back(signal?: AbortSignal, guard?: ReadingSessionGuard): Promise<ReadingNavigationReceipt>;
  forward(signal?: AbortSignal, guard?: ReadingSessionGuard): Promise<ReadingNavigationReceipt>;
  step(
    direction: import("@read-aware/core").ReadingStep,
    signal?: AbortSignal,
    guard?: ReadingSessionGuard,
  ): Promise<ReadingNavigationReceipt>;
  close(signal?: AbortSignal, guard?: ReadingSessionGuard): Promise<void>;
  reload(signal?: AbortSignal, guard?: ReadingSessionGuard): Promise<ReadingNavigationReceipt>;
};

export type ReadingDomain = {
  queries: ReadingQueries;
  commands: ReadingCommands;
  events: {
    observeEmphasis(handler: (snapshot: import("@read-aware/core").ReadingEmphasisSnapshot[]) => unknown): () => void;
    subscribe: DomainEventSubscribe<(typeof READING_EVENTS)[number]>;
    observeSession(handler: (snapshot: ReadingSessionSnapshot) => unknown): () => void;
    observeTime(
      query: import("@read-aware/core").ReadingTimeQuery,
      handler: (event: import("@read-aware/core").ReadingTimeObservation) => unknown,
    ): () => void;
  };
};

/** Several books' reading state at once. Host composition for the Agent, not part of the surface plugins receive. */
export async function getBookStatsFor(bookIds: readonly string[]): Promise<BookStats[]> {
  const [books, store] = await Promise.all([getBookRecords(bookIds), loadReadingStatsStore()]);
  return books.map((book) => toBookStats(book, store[book.id]));
}

export function createReadingDomain(
  origin: DomainActor,
  lifetime?: AbortSignal,
  trackCleanup?: (work: Promise<void>) => void,
  owners: DomainActorOwners = {},
): ReadingDomain {
  const emphasis = (owners.emphasis ??= readingEmphasis.forOwner(
    actorOrigin(origin) === "agent" ? agentEmphasisOwner : {},
    lifetime,
    trackCleanup,
  ));
  const queries: ReadingQueries = {
    emphasis: async () => emphasis.list(),
    session: async () => readingRuntime.snapshot(),
    stats: {
      time: queryReadingTime,
      insights: queryReadingInsights,
      forBook: async (bookId) => {
        const book = await getBookRecord(String(bookId));
        if (!book) return null;
        const store = await loadReadingStatsStore();
        return toBookStats(book, store[book.id]);
      },
      list: async () => {
        const [allBooks, store] = await Promise.all([listLibraryBooks(), loadReadingStatsStore()]);
        return allBooks.map((book) => toBookStats(book, store[book.id]));
      },
      overview: async () => {
        const [allBooks, store] = await Promise.all([listLibraryBooks(), loadReadingStatsStore()]);
        const daily: Record<string, number> = {};
        let totalMs = 0;
        let first: number | null = null;
        let last: number | null = null;
        for (const entry of Object.values(store)) {
          totalMs += entry.totalMs;
          for (const [day, ms] of Object.entries(entry.daily)) {
            daily[day] = (daily[day] ?? 0) + ms;
          }
          if (entry.firstStartedAt != null && (first == null || entry.firstStartedAt < first)) {
            first = entry.firstStartedAt;
          }
          if (entry.lastReadAt != null && (last == null || entry.lastReadAt > last)) {
            last = entry.lastReadAt;
          }
        }
        return {
          totalMs,
          daily,
          firstReadAt: first != null ? new Date(first).toISOString() : undefined,
          lastReadAt: last != null ? new Date(last).toISOString() : undefined,
          booksReading: allBooks.filter((book) => book.readingStatus === "reading").length,
          booksFinished: allBooks.filter((book) => book.readingStatus === "finished").length,
        };
      },
    },
  };

  const commands: ReadingCommands = {
    putEmphasis: (input, signal, guard) => emphasis.put(input, signal, guard, origin),
    removeEmphasis: (input, signal, guard) => emphasis.remove(input, signal, guard, origin),
    selectRange: (range, signal, guard) => readingRuntime.selectRange(range, signal, guard, origin),
    clearSelection: (expectedId, signal, guard) => readingRuntime.clearSelection(expectedId, signal, guard, origin),
    setControls: (visible, signal, guard) => readingRuntime.setControls(visible, signal, guard, origin),
    configureMode: (input, signal, guard) => readingRuntime.configureMode(input, signal, guard, origin),
    returnToMode: (signal, guard) => readingRuntime.returnToMode(signal, guard, origin),
    stepMode: (direction, signal, guard) => readingRuntime.stepMode(direction, signal, guard, origin),
    controlPlayback: (action, signal, guard) => readingRuntime.controlPlayback(action, origin, signal, guard),
    openBook: (bookId, signal) => readingRuntime.navigate({ bookId }, signal, origin),
    goTo: (target, signal) => readingRuntime.navigate(target, signal, origin),
    back: (signal, guard) => readingRuntime.back(signal, guard, origin),
    forward: (signal, guard) => readingRuntime.forward(signal, guard, origin),
    step: (direction, signal, guard) => readingRuntime.step(direction, signal, guard, origin),
    reload: (signal, guard) => readingRuntime.reload(signal, guard, origin),
    close: (signal, guard) => readingRuntime.close(signal, guard, origin),
    setFinished: async (bookId, finished) => {
      await setLibraryBookFinished(String(bookId), finished === true, origin);
      announceBooksChanged([String(bookId)], origin);
    },
  };

  return {
    queries,
    commands,
    events: {
      subscribe: domainSubscribe(READING_EVENTS, actorOrigin(origin)),
      observeEmphasis: emphasis.observe,
      observeSession: (handler) => readingRuntime.observe(handler),
      observeTime: (query, handler) => readingTimeObserver.observe(query, handler, origin),
    },
  };
}
