import { expect, test } from "bun:test";
import type { LibraryBook } from "@/features/library";
import { emptyBookStats, type ReadingStatsStore } from "@/features/reader/lib/reading-stats";
import {
  calendarMonth,
  countDays,
  dateOfKey,
  finishedDay,
  firstWeekday,
  readingByDay,
  readingIn,
  readingRecord,
  readingSpan,
  shiftMonth,
  shiftYear,
  totalMs,
} from "./reading-record";

const read = (bookId: string, daily: Record<string, number>) => ({ ...emptyBookStats(bookId), daily });
const store: ReadingStatsStore = {
  walden: read("walden", { "2026-12-05": 30, "2026-12-01": 10, "2026-11-30": 500 }),
  emma: read("emma", { "2026-12-05": 60, "2025-12-31": 7, "2026-12-09": 0 }),
};

test("a period holds the books read in it, the longest read first, and nothing from beside it", () => {
  const december = readingIn(store, "2026-12");
  expect(december).toEqual([
    { bookId: "emma", ms: 60, days: ["2026-12-05"] },
    { bookId: "walden", ms: 40, days: ["2026-12-01", "2026-12-05"] },
  ]);
  expect(totalMs(december)).toBe(100);
  // A day two books were read on is one day.
  expect(countDays(december)).toBe(2);
  expect(readingIn(store, "2026").map(({ bookId, ms }) => [bookId, ms])).toEqual([
    ["walden", 540],
    ["emma", 60],
  ]);
  expect(readingIn(store, "2024")).toEqual([]);
});

test("a day has its books by the time they were read that day, whatever the month says", () => {
  const books = readingByDay({ ...store, walden: read("walden", { "2026-12-05": 30, "2026-12-01": 900 }) }, "2026-12");
  expect(books.get("2026-12-05")!.map(({ bookId, ms }) => [bookId, ms])).toEqual([
    ["emma", 60],
    ["walden", 30],
  ]);
  expect(books.has("2026-12-09")).toBe(false);
});

test("the days with reading span the record; a day of no time is not one", () => {
  expect(readingSpan(store)).toEqual({ first: "2025-12-31", last: "2026-12-05" });
  expect(readingSpan({ a: read("a", { "2026-01-01": 0 }) })).toBeNull();
  expect(readingRecord({}, [], Date.now())).toBeNull();
});

test("months and years step over their ends", () => {
  expect(shiftMonth("2026-12", 1)).toBe("2027-01");
  expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  expect(shiftYear("2026", -1)).toBe("2025");
  expect(dateOfKey("2026").getMonth()).toBe(0);
});

test("a month starts under its weekday, on whichever day the week begins", () => {
  // 1 December 2026 is a Tuesday.
  expect(calendarMonth("2026-12", 1).lead).toBe(1);
  expect(calendarMonth("2026-12", 0).lead).toBe(2);
  expect(calendarMonth("2026-12", 6).lead).toBe(3);
  expect(calendarMonth("2028-02", 1).days).toHaveLength(29);
  expect(calendarMonth("2026-12", 1).days.at(-1)).toBe("2026-12-31");
  // Sunday in the United States, Monday in Germany.
  expect([firstWeekday("en-US"), firstWeekday("de")]).toEqual([0, 1]);
});

test("a book is finished on the day it was, on its last day where that is not known, and not before it is", () => {
  const finishedAt = new Date(2026, 11, 7, 23, 30).toISOString();
  const book = (fields: Partial<LibraryBook>) => ({ readingStatus: "finished", ...fields }) as LibraryBook;
  expect(finishedDay(book({ finishedAt }), store.walden)).toBe("2026-12-07");
  expect(finishedDay(book({ finishedAt: null }), store.walden)).toBe("2026-12-05");
  expect(finishedDay(book({ finishedAt: null }), undefined)).toBeNull();
  // Read again since: the old day no longer says anything.
  expect(finishedDay(book({ readingStatus: "reading", finishedAt }), store.walden)).toBeNull();
});
