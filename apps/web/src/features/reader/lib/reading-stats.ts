/**
 * Per-book reading-time stats.
 *
 * This is the storage boundary the rest of the app talks to for "how long has
 * this book been read." The projection is the SQLite `reading_time_totals` /
 * `reading_time_daily` / `reading_time_hourly` tables, derived from
 * `book.timeRecorded` events. Boot reads the tables into the platform snapshot
 * (interim-projections); after boot the live figures accumulate in the
 * readingStatsAtom, while durability runs through the reading-session
 * scratch pad (`platform/reading-session.ts`) — never a direct projection
 * write. The
 * browser shell keeps no durable stats (pure UI shell).
 *
 * All durations are milliseconds of *active* reading time. Day buckets are keyed
 * by local calendar day so the weekly chart matches the reader's wall clock.
 */

import { isTauri } from "@/platform/environment";
import { getReadingTimeSnapshot, loadReadingTime, type ReadingTimeWire } from "@/platform/interim-projections";
import { localDayKey, localHour } from "@/platform/reading-session";
export { localDayKey, localHour };

/** Milliseconds of reading keyed by local day, e.g. `{ "2026-06-25": 840000 }`. */
export type DailyReadingMap = Record<string, number>;

/** Reading time (ms) bucketed by local hour-of-day, a fixed 24-slot histogram. */
export type HourlyReadingBuckets = number[];

export type BookReadingStats = {
  bookId: string;
  /** Epoch ms when reading time was first recorded for this book. */
  firstStartedAt: number | null;
  /** Epoch ms of the most recent recorded reading activity. */
  lastReadAt: number | null;
  /** Cumulative active reading time, in ms. */
  totalMs: number;
  daily: DailyReadingMap;
  /** All-time reading time by local hour-of-day (length 24, index 0 = midnight). */
  byHour: HourlyReadingBuckets;
};

/** All books' stats, keyed by library book id. */
export type ReadingStatsStore = Record<string, BookReadingStats>;

/** A fresh 24-slot hour histogram, all zero. */
export function emptyHourBuckets(): HourlyReadingBuckets {
  return new Array(24).fill(0);
}

export function emptyBookStats(bookId: string): BookReadingStats {
  return {
    bookId,
    firstStartedAt: null,
    lastReadAt: null,
    totalMs: 0,
    daily: {},
    byHour: emptyHourBuckets(),
  };
}

/** Assemble the typed store from the three-table wire shape. */
export function storeFromWire(wire: ReadingTimeWire): ReadingStatsStore {
  const result: ReadingStatsStore = {};
  const of = (bookId: string): BookReadingStats => (result[bookId] ??= emptyBookStats(bookId));
  for (const row of wire.totals) {
    const stats = of(row.bookId);
    stats.totalMs = row.totalMs;
    stats.firstStartedAt = row.firstStartedAt ?? null;
    stats.lastReadAt = row.lastReadAt ?? null;
  }
  for (const row of wire.daily) of(row.bookId).daily[row.localDay] = row.ms;
  for (const row of wire.hourly) {
    if (row.localHour >= 0 && row.localHour < 24) of(row.bookId).byHour[row.localHour] = row.ms;
  }
  return result;
}

/** The projection and this device's open sessions on top: all that was read, the book under way included. */
export function shownFromWire(wire: ReadingTimeWire): ReadingStatsStore {
  const result = storeFromWire(wire);
  for (const { bookId, localDay, localHour: hour, ms, startedAt, lastAt } of wire.open) {
    const stats = (result[bookId] ??= emptyBookStats(bookId));
    stats.totalMs += ms;
    stats.daily[localDay] = (stats.daily[localDay] ?? 0) + ms;
    if (hour >= 0 && hour < 24) stats.byHour[hour] += ms;
    stats.firstStartedAt = Math.min(stats.firstStartedAt ?? startedAt, startedAt);
    stats.lastReadAt = Math.max(stats.lastReadAt ?? lastAt, lastAt);
  }
  return result;
}

/** What was read as of boot (empty in the browser shell). */
export function getReadingStatsStore(): ReadingStatsStore {
  if (!isTauri()) return {};
  return shownFromWire(getReadingTimeSnapshot());
}

/** Fresh async read of the SQLite projection, of closed sessions only (the reading domain's `getTime`). */
export async function loadReadingStatsStore(): Promise<ReadingStatsStore> {
  return storeFromWire(await loadReadingTime());
}

/** Fresh async read of what was read, this device's open sessions included. */
export async function loadShownReadingStats(): Promise<ReadingStatsStore> {
  return shownFromWire(await loadReadingTime());
}

export function getBookReadingStats(store: ReadingStatsStore, bookId: string): BookReadingStats {
  return store[bookId] ?? emptyBookStats(bookId);
}

/**
 * Add a chunk of active reading time to a book. Pure: returns a new store with
 * the book's total and today's bucket incremented and timestamps advanced. A
 * non-positive `ms` is ignored.
 */
export function addReadingTime(store: ReadingStatsStore, bookId: string, ms: number, now: number): ReadingStatsStore {
  if (!(ms > 0)) return store;
  const prev = store[bookId] ?? emptyBookStats(bookId);
  const dayKey = localDayKey(now);
  const hour = localHour(now);
  const byHour = prev.byHour.slice();
  byHour[hour] += ms;
  return {
    ...store,
    [bookId]: {
      bookId,
      firstStartedAt: prev.firstStartedAt ?? now,
      lastReadAt: now,
      totalMs: prev.totalMs + ms,
      daily: { ...prev.daily, [dayKey]: (prev.daily[dayKey] ?? 0) + ms },
      byHour,
    },
  };
}

/**
 * Compact human duration: `<1m`, `42m`, `3h`, `3h 20m`.
 *
 * Delegates to the locale-aware formatter so unit abbreviations follow the app
 * language. Kept as a re-export here so the many existing call sites (reader,
 * stats, charts) localize with no change.
 */
export { formatDuration as formatReadingDuration } from "@/i18n/format";
