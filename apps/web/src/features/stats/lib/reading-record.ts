/**
 * What was read in a month or a year, from the reading-time store: per book,
 * the time and the local days. Days are `YYYY-MM-DD` keys, months `YYYY-MM`
 * and years `YYYY`, so a period is a prefix of the days in it.
 */
import type { LibraryBook } from "@/features/library";
import { localDayKey, type BookReadingStats, type ReadingStatsStore } from "@/features/reader";

export type BookReading = {
  bookId: string;
  ms: number;
  /** The days it was read, in order. */
  days: string[];
};

export const monthOfDay = (day: string) => day.slice(0, 7);
export const yearOfDay = (day: string) => day.slice(0, 4);

/** Noon of a day (of the first, for a month or a year): no change of clocks moves it to another date. */
export function dateOfKey(key: string): Date {
  const [year, month = 1, day = 1] = key.split("-").map(Number);
  return new Date(year!, month - 1, day, 12);
}

export function shiftMonth(month: string, by: number): string {
  const date = dateOfKey(month);
  date.setMonth(date.getMonth() + by);
  return monthOfDay(localDayKey(date.getTime()));
}

export const shiftYear = (year: string, by: number) => String(Number(year) + by).padStart(4, "0");

const daysRead = (stats: BookReadingStats) =>
  Object.keys(stats.daily)
    .filter((day) => stats.daily[day]! > 0)
    .sort();

/** The first and the last day anything was read; null where nothing was. */
export function readingSpan(store: ReadingStatsStore): { first: string; last: string } | null {
  const days = Object.values(store).flatMap(daysRead).sort();
  return days.length ? { first: days[0]!, last: days.at(-1)! } : null;
}

/** The books read in a period, the longest read first. */
export function readingIn(store: ReadingStatsStore, period: string): BookReading[] {
  return Object.values(store)
    .map((stats) => {
      const days = daysRead(stats).filter((day) => day.startsWith(period));
      return { bookId: stats.bookId, ms: days.reduce((sum, day) => sum + stats.daily[day]!, 0), days };
    })
    .filter(({ days }) => days.length > 0)
    .sort((a, b) => b.ms - a.ms);
}

/** The books of each day of a period, the longest read that day first. */
export function readingByDay(store: ReadingStatsStore, period: string): Map<string, BookReading[]> {
  const byDay = new Map<string, BookReading[]>();
  for (const { bookId, days } of readingIn(store, period))
    for (const day of days) {
      const books = byDay.get(day) ?? [];
      books.push({ bookId, ms: store[bookId]!.daily[day]!, days: [day] });
      byDay.set(day, books);
    }
  for (const books of byDay.values()) books.sort((a, b) => b.ms - a.ms);
  return byDay;
}

export const totalMs = (readings: readonly BookReading[]) => readings.reduce((sum, { ms }) => sum + ms, 0);
export const countDays = (readings: readonly BookReading[]) => new Set(readings.flatMap(({ days }) => days)).size;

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

/** The days of a month, and how many places of its first week come before them. */
export function calendarMonth(month: string, firstWeekday: number): { lead: number; days: string[] } {
  const first = dateOfKey(month);
  const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return {
    lead: (first.getDay() - firstWeekday + 7) % 7,
    days: Array.from({ length: count }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`),
  };
}

/** All the stats page is drawn from. */
export type ReadingRecord = {
  store: ReadingStatsStore;
  /** The books of the library; one read and since removed is not among them. */
  books: ReadonlyMap<string, LibraryBook>;
  /** The day each finished book was finished. */
  finished: ReadonlyMap<string, string>;
  today: string;
  /** The first and the last day with reading. */
  first: string;
  last: string;
};

/** Null while nothing has been read. */
export function readingRecord(
  store: ReadingStatsStore,
  books: readonly LibraryBook[],
  now: number,
): ReadingRecord | null {
  const span = readingSpan(store);
  if (!span) return null;
  const finished = new Map<string, string>();
  for (const book of books) {
    const day = finishedDay(book, store[book.id]);
    if (day) finished.set(book.id, day);
  }
  return { store, books: new Map(books.map((book) => [book.id, book])), finished, today: localDayKey(now), ...span };
}

type WeekInfoLocale = Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };

/** The day a week starts on where the language is spoken, as `Date.getDay()` counts them; Monday where the engine does not know. */
export function firstWeekday(locale: string): number {
  const info = new Intl.Locale(locale) as WeekInfoLocale;
  return (info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay ?? 1) % 7;
}
