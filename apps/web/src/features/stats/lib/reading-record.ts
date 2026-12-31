/**
 * What was read, day by day: all the stats page is drawn from. Days are
 * `YYYY-MM-DD` keys, months `YYYY-MM` and years `YYYY`, so a period is a
 * prefix of the days in it.
 *
 * A day of reading is the reader's own day where they read it: the device that
 * recorded the time put the day on it. When a book was finished and when a
 * passage was marked are moments, and fall on a day of the device that shows
 * them. Read far from home, the three can be a day apart.
 */
import type { LibraryBook } from "@/features/library";
import { localDayKey, type BookReadingStats, type ReadingStatsStore } from "@/features/reader/runtime";

/** One book on one day. */
export type DayReading = { bookId: string; ms: number };

/** One book in a month or a year. */
export type BookReading = DayReading & {
  /** The days it was read, in order. */
  days: string[];
};

/** The days of the earliest and the latest mark. */
export type MarkedSpan = { first: string; last: string };

export type ReadingRecord = {
  /** The books of the library; one read and since removed is not among them. */
  books: ReadonlyMap<string, LibraryBook>;
  /** What was read of them each day, in order; of a day the longest read first. */
  days: ReadonlyMap<string, readonly DayReading[]>;
  /** The time each day that went to books no longer in the library. */
  removed: ReadonlyMap<string, number>;
  /** The first day each book was read. */
  begun: ReadonlyMap<string, string>;
  /** The day each finished book was finished. */
  finished: ReadonlyMap<string, string>;
  /** The books finished on a day. */
  finishedOn: ReadonlyMap<string, readonly string[]>;
  today: string;
  /** The first and the last day there is anything to say about. */
  first: string;
  last: string;
};

export const monthOfDay = (day: string) => day.slice(0, 7);
export const yearOfDay = (day: string) => day.slice(0, 4);
export const isYear = (period: string) => period.length === 4;

/** Noon of a day (of the first, for a month or a year): no change of clocks moves it to another date. */
export function dateOfKey(key: string): Date {
  const [year, month = 1, day = 1] = key.split("-").map(Number);
  return new Date(year!, month - 1, day, 12);
}

export function shiftDay(day: string, by: number): string {
  const date = dateOfKey(day);
  date.setDate(date.getDate() + by);
  return localDayKey(date.getTime());
}

export function shiftMonth(month: string, by: number): string {
  const date = dateOfKey(month);
  date.setMonth(date.getMonth() + by);
  return monthOfDay(localDayKey(date.getTime()));
}

/** The month, or the year, so many after this one. */
export const shiftPeriod = (period: string, by: number) =>
  isYear(period) ? String(Number(period) + by).padStart(4, "0") : shiftMonth(period, by);

/** The longest read first. The same time leaves nothing to chance: every device puts the same book first. */
const longestFirst = (a: DayReading, b: DayReading) => b.ms - a.ms || (a.bookId < b.bookId ? -1 : 1);

const daysRead = (stats: BookReadingStats) =>
  Object.keys(stats.daily)
    .filter((day) => stats.daily[day]! > 0)
    .sort();

/**
 * The day a book was finished; null while it is not. For one finished before
 * this device's record of it begins, the last day it was read stands in.
 */
export function finishedDay(
  book: Pick<LibraryBook, "finishedAt" | "readingStatus">,
  stats: BookReadingStats | undefined,
): string | null {
  if (book.readingStatus !== "finished") return null;
  if (book.finishedAt) return localDayKey(Date.parse(book.finishedAt));
  return stats ? (daysRead(stats).at(-1) ?? null) : null;
}

/**
 * The record of a library. `marked` is the days of the reader's earliest and
 * latest highlight or note, which may lie outside of what was read here. Null
 * where there is nothing at all.
 */
export function readingRecord(
  store: ReadingStatsStore,
  library: readonly LibraryBook[],
  now: number,
  marked: MarkedSpan | null = null,
): ReadingRecord | null {
  const books = new Map(library.map((book) => [book.id, book]));
  const days = new Map<string, DayReading[]>();
  const removed = new Map<string, number>();
  const begun = new Map<string, string>();
  for (const stats of Object.values(store)) {
    const { bookId } = stats;
    const read = daysRead(stats);
    if (!books.has(bookId)) {
      for (const day of read) removed.set(day, (removed.get(day) ?? 0) + stats.daily[day]!);
      continue;
    }
    if (read.length) begun.set(bookId, read[0]!);
    for (const day of read) {
      const reading = { bookId, ms: stats.daily[day]! };
      const others = days.get(day);
      if (others) others.push(reading);
      else days.set(day, [reading]);
    }
  }
  for (const readings of days.values()) readings.sort(longestFirst);

  const finished = new Map<string, string>();
  const finishedOn = new Map<string, string[]>();
  for (const book of library) {
    const day = finishedDay(book, store[book.id]);
    if (!day) continue;
    finished.set(book.id, day);
    const others = finishedOn.get(day);
    if (others) others.push(book.id);
    else finishedOn.set(day, [book.id]);
  }
  for (const ids of finishedOn.values()) ids.sort();

  const all = [
    ...days.keys(),
    ...removed.keys(),
    ...finishedOn.keys(),
    ...(marked ? [marked.first, marked.last] : []),
  ].sort();
  if (all.length === 0) return null;
  return {
    books,
    days: new Map([...days].sort(([a], [b]) => (a < b ? -1 : 1))),
    removed,
    begun,
    finished,
    finishedOn,
    today: localDayKey(now),
    first: all[0]!,
    last: all.at(-1)!,
  };
}

/** The last day the page leads to: today, or a day a clock ahead of this one put something on. */
export const lastDay = (record: ReadingRecord) => (record.last > record.today ? record.last : record.today);

/** The months of a year the page leads to, in order. */
export function monthsOf(record: ReadingRecord, year: string): string[] {
  const [first, last] = [monthOfDay(record.first), monthOfDay(lastDay(record))];
  return Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, "0")}`).filter(
    (month) => month >= first && month <= last,
  );
}

/** The period before or after, where the page leads there. */
export function besidePeriod(record: ReadingRecord, period: string, by: -1 | 1): string | null {
  const beside = shiftPeriod(period, by);
  const within = beside >= record.first.slice(0, beside.length) && beside <= lastDay(record).slice(0, beside.length);
  return within ? beside : null;
}

/** The days of a period something was read on, in order. */
export const daysIn = (record: ReadingRecord, period: string) =>
  [...record.days.keys()].filter((day) => day.startsWith(period));

export const totalMs = (readings: readonly DayReading[]) => readings.reduce((sum, { ms }) => sum + ms, 0);

/** The time read in a period. */
export const timeIn = (record: ReadingRecord, period: string) =>
  daysIn(record, period).reduce((sum, day) => sum + totalMs(record.days.get(day)!), 0);

/** The time in a period that went to books no longer in the library. */
export function removedIn(record: ReadingRecord, period: string): number {
  let sum = 0;
  for (const [day, ms] of record.removed) if (day.startsWith(period)) sum += ms;
  return sum;
}

/** The books finished in a period. */
export function finishedIn(record: ReadingRecord, period: string): string[] {
  return [...record.finished].filter(([, day]) => day.startsWith(period)).map(([bookId]) => bookId);
}

/** The books read in a period, the longest read first. */
export function readingIn(record: ReadingRecord, period: string): BookReading[] {
  const readings = new Map<string, BookReading>();
  for (const day of daysIn(record, period))
    for (const { bookId, ms } of record.days.get(day)!) {
      const reading = readings.get(bookId);
      if (reading) {
        reading.ms += ms;
        reading.days.push(day);
      } else readings.set(bookId, { bookId, ms, days: [day] });
    }
  return [...readings.values()].sort(longestFirst);
}

/** Read for less than this in a day, a book was only leafed through. */
export const LEAFED_MS = 2 * 60_000;

/**
 * The books of a year in the order they were taken up, and how many more were
 * only leafed through. A book finished in the year is one of them however
 * little of it was read here.
 */
export function booksOfYear(record: ReadingRecord, year: string): { books: BookReading[]; leafed: number } {
  const read = readingIn(record, year);
  const known = new Set(read.map(({ bookId }) => bookId));
  const unread = finishedIn(record, year)
    .filter((bookId) => !known.has(bookId))
    .map((bookId): BookReading => ({ bookId, ms: 0, days: [] }));
  const all = [...read, ...unread];
  const worth = all.filter(({ bookId, ms }) => ms >= LEAFED_MS || record.finished.get(bookId)?.startsWith(year));
  // Where nothing was read for longer, what was leafed through is what there is.
  const books = worth.length ? worth : all;
  const start = ({ bookId, days }: BookReading) => days[0] ?? record.finished.get(bookId)!;
  return {
    books: [...books].sort((a, b) => (start(a) === start(b) ? longestFirst(a, b) : start(a) < start(b) ? -1 : 1)),
    leafed: all.length - books.length,
  };
}

/** The days of a month, and how many places of its first week come before them. */
export function calendarMonth(month: string, firstWeekday: number): { lead: number; days: string[] } {
  const first = dateOfKey(month);
  const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return {
    lead: (first.getDay() - firstWeekday + 7) % 7,
    days: Array.from({ length: count }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`),
  };
}

type WeekInfoLocale = Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };

/** The day a week starts on where the language is spoken, as `Date.getDay()` counts them; Monday where the engine does not know. */
export function firstWeekday(locale: string): number {
  const info = new Intl.Locale(locale) as WeekInfoLocale;
  return (info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay ?? 1) % 7;
}
