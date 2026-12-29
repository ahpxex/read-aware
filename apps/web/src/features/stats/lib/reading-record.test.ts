import { expect, test } from "bun:test";
import type { LibraryBook } from "@/features/library";
import { emptyBookStats, type ReadingStatsStore } from "@/features/reader/lib/reading-stats";
import {
  besidePeriod,
  booksOfYear,
  calendarMonth,
  dateOfKey,
  daysIn,
  finishedDay,
  finishedIn,
  firstWeekday,
  monthsOf,
  readingIn,
  readingRecord,
  removedIn,
  shiftDay,
  shiftMonth,
  shiftPeriod,
  timeIn,
} from "./reading-record";

const MINUTE = 60_000;
const NOW = new Date(2026, 11, 29, 20).getTime();
const read = (bookId: string, minutes: Record<string, number>) => ({
  ...emptyBookStats(bookId),
  daily: Object.fromEntries(Object.entries(minutes).map(([day, count]) => [day, count * MINUTE])),
});
const book = (id: string, fields: Partial<LibraryBook> = {}) =>
  ({ id, title: id, readingStatus: "reading", finishedAt: null, ...fields }) as LibraryBook;
const finished = (id: string, day?: string) =>
  book(id, { readingStatus: "finished", finishedAt: day ? dateOfKey(day).toISOString() : null });

const store: ReadingStatsStore = {
  walden: read("walden", { "2026-12-05": 30, "2026-12-01": 10, "2026-11-30": 500 }),
  emma: read("emma", { "2026-12-05": 60, "2025-12-31": 7, "2026-12-09": 0 }),
};
const library = [book("walden"), book("emma")];
const record = readingRecord(store, library, NOW)!;

test("a period holds the books read in it, the longest read first, and nothing from beside it", () => {
  expect(readingIn(record, "2026-12")).toEqual([
    { bookId: "emma", ms: 60 * MINUTE, days: ["2026-12-05"] },
    { bookId: "walden", ms: 40 * MINUTE, days: ["2026-12-01", "2026-12-05"] },
  ]);
  expect(timeIn(record, "2026-12")).toBe(100 * MINUTE);
  // A day two books were read on is one day; a day of no time is none.
  expect(daysIn(record, "2026-12")).toEqual(["2026-12-01", "2026-12-05"]);
  expect(readingIn(record, "2026").map(({ bookId }) => bookId)).toEqual(["walden", "emma"]);
  expect(readingIn(record, "2024")).toEqual([]);
});

test("a day has its books by the time they were read that day, and by their ids where that is the same", () => {
  expect(record.days.get("2026-12-05")!.map(({ bookId }) => bookId)).toEqual(["emma", "walden"]);
  const same = { b: read("b", { "2026-12-05": 5 }), a: read("a", { "2026-12-05": 5 }) };
  const tied = readingRecord(same, [book("a"), book("b")], NOW)!;
  expect(tied.days.get("2026-12-05")!.map(({ bookId }) => bookId)).toEqual(["a", "b"]);
});

test("time of a book no longer in the library is counted apart, and in no figure of the period", () => {
  const without = readingRecord(store, [book("emma")], NOW)!;
  expect(timeIn(without, "2026-12")).toBe(60 * MINUTE);
  expect(removedIn(without, "2026-12")).toBe(40 * MINUTE);
  expect(removedIn(without, "2026-11")).toBe(500 * MINUTE);
  expect(without.days.has("2026-12-01")).toBe(false);
  // Its days are still part of the record's span.
  expect(monthsOf(without, "2026")[0]).toBe("2026-01");
});

test("the record begins with the first thing there is, be it a mark or a book finished, and leads to today", () => {
  expect([record.first, record.last]).toEqual(["2025-12-31", "2026-12-05"]);
  expect(readingRecord(store, library, NOW, { first: "2024-02-03", last: "2024-02-04" })!.first).toBe("2024-02-03");
  expect(readingRecord({}, [finished("emma", "2023-05-06")], NOW)!.first).toBe("2023-05-06");
  expect(readingRecord({ a: read("a", { "2026-01-01": 0 }) }, [book("a")], NOW)).toBeNull();
  expect(readingRecord({}, library, NOW)).toBeNull();

  expect(monthsOf(record, "2025")).toEqual(["2025-12"]);
  expect(monthsOf(record, "2026")).toHaveLength(12);
  expect(besidePeriod(record, "2026-12", 1)).toBeNull();
  expect(besidePeriod(record, "2026-01", -1)).toBe("2025-12");
  expect(besidePeriod(record, "2025-12", -1)).toBeNull();
  expect(besidePeriod(record, "2026", -1)).toBe("2025");
  expect(besidePeriod(record, "2026", 1)).toBeNull();
});

test("a day another device’s clock put ahead of this one can be reached", () => {
  const marked = readingRecord(store, library, NOW, { first: "2026-12-29", last: "2027-01-01" })!;
  expect(besidePeriod(marked, "2026-12", 1)).toBe("2027-01");
  const ahead = readingRecord({ a: read("a", { "2027-02-01": 5 }) }, [book("a")], NOW)!;
  expect(monthsOf(ahead, "2027")).toEqual(["2027-02"]);
  expect(besidePeriod(ahead, "2027-02", 1)).toBeNull();
});

test("a book is finished on the day it was, on its last day where that is not known, and not before it is", () => {
  const late = new Date(2026, 11, 7, 23, 30).toISOString();
  expect(finishedDay({ readingStatus: "finished", finishedAt: late }, store.walden)).toBe("2026-12-07");
  expect(finishedDay(finished("walden"), store.walden)).toBe("2026-12-05");
  expect(finishedDay(finished("walden"), undefined)).toBeNull();
  // Read again since: the old day no longer says anything.
  expect(finishedDay({ readingStatus: "reading", finishedAt: late }, store.walden)).toBeNull();

  const done = readingRecord(store, [finished("walden", "2026-12-07"), finished("emma", "2026-11-02")], NOW)!;
  expect(finishedIn(done, "2026-12")).toEqual(["walden"]);
  expect(finishedIn(done, "2026")).toEqual(["walden", "emma"]);
});

test("the books of a year stand in the order they were taken up; those only leafed through are counted", () => {
  const year = readingRecord(
    { ...store, glance: read("glance", { "2026-03-01": 1 }), done: read("done", { "2026-04-01": 1 }) },
    [...library, book("glance"), finished("done", "2026-04-01"), finished("elsewhere", "2026-06-06")],
    NOW,
  )!;
  const { books, leafed } = booksOfYear(year, "2026");
  // One finished this year is one of its books, however little of it was read here.
  expect(books.map(({ bookId }) => bookId)).toEqual(["done", "elsewhere", "walden", "emma"]);
  expect(leafed).toBe(1);
  // Where nothing was read for longer, that is what there is.
  const glances = readingRecord({ glance: read("glance", { "2026-03-01": 1 }) }, [book("glance")], NOW)!;
  expect(booksOfYear(glances, "2026")).toMatchObject({ books: [{ bookId: "glance" }], leafed: 0 });
});

test("days, months and years step over their ends", () => {
  expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
  expect(shiftDay("2028-03-01", -1)).toBe("2028-02-29");
  expect(shiftMonth("2026-12", 1)).toBe("2027-01");
  expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  expect(shiftPeriod("2026", -1)).toBe("2025");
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
