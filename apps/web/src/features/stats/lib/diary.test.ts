import { expect, test } from "bun:test";
import type { Annotation } from "@/features/annotations";
import type { LibraryBook } from "@/features/library";
import { emptyBookStats } from "@/features/reader/lib/reading-stats";
import { boundsOf, countDays, diaryOf, entryOf, linesOf } from "./diary";
import { dateOfKey, readingRecord } from "./reading-record";

const MINUTE = 60_000;
const NOW = new Date(2026, 11, 29, 20).getTime();

/** Minutes of each book by the day of December 2026; the books finished on a day; and those since removed. */
function december(
  read: Record<string, Record<number, number>>,
  { finished = {}, gone = [] }: { finished?: Record<string, number>; gone?: string[] } = {},
) {
  const key = (day: number) => `2026-12-${String(day).padStart(2, "0")}`;
  const ids = [...new Set([...Object.keys(read), ...Object.keys(finished)])];
  return readingRecord(
    Object.fromEntries(
      Object.entries(read).map(([id, days]) => [
        id,
        {
          ...emptyBookStats(id),
          daily: Object.fromEntries(Object.entries(days).map(([day, minutes]) => [key(Number(day)), minutes * MINUTE])),
        },
      ]),
    ),
    ids
      .filter((id) => !gone.includes(id))
      .map(
        (id) =>
          ({
            id,
            title: id,
            readingStatus: finished[id] ? "finished" : "reading",
            finishedAt: finished[id] ? dateOfKey(key(finished[id])).toISOString() : null,
          }) as LibraryBook,
      ),
    NOW,
  )!;
}
const mark = (bookId: string, day: number, hour = 12) =>
  ({ id: `${bookId}-${day}-${hour}`, bookId, createdAt: new Date(2026, 11, day, hour).toISOString() }) as Annotation;
const spans = (entries: ReturnType<typeof diaryOf>) =>
  entries.map(({ from, to }) => [Number(from.slice(-2)), Number(to.slice(-2))]);

test("days in a row with one book are told together, up to a day that has more to say", () => {
  const record = december({ a: { 1: 10, 2: 10, 3: 10, 4: 10, 5: 10, 7: 10 }, b: { 4: 20 } });
  const entries = diaryOf(record, "2026-12", []);
  // The first day began the book, the fourth had two, and nothing was read on the sixth.
  expect(spans(entries)).toEqual([
    [7, 7],
    [5, 5],
    [4, 4],
    [2, 3],
    [1, 1],
  ]);
  expect(linesOf(record, entries[3]!)).toEqual([{ says: "days", bookId: "a", ms: 20 * MINUTE, count: 2 }]);
  expect(entryOf(entries, "2026-12-03")).toBe(entries[3]!);
  expect(entryOf(entries, "2026-12-06")).toBeUndefined();
});

test("a day something was marked or finished on is told on its own, though no time was recorded", () => {
  const record = december({ a: { 1: 10, 2: 10, 3: 10, 4: 10 } }, { finished: { b: 20 } });
  const entries = diaryOf(record, "2026-12", [mark("a", 3), mark("a", 15), mark("a", 15, 13)]);
  expect(spans(entries)).toEqual([
    [20, 20],
    [15, 15],
    [4, 4],
    [3, 3],
    [2, 2],
    [1, 1],
  ]);
  expect(entries[1]!.marks.map(({ id }) => id)).toEqual(["a-15-12", "a-15-13"]);
  expect(linesOf(record, entries[1]!)).toEqual([]);
  expect(linesOf(record, entries[0]!)).toEqual([{ says: "finishedOnly", bookId: "b" }]);
});

test("a mark of another month, or in a book that is gone, is not in the diary", () => {
  const record = december({ a: { 1: 10 }, gone: { 2: 10 } }, { gone: ["gone"] });
  const november = { ...mark("a", 1), createdAt: new Date(2026, 10, 30, 23).toISOString() };
  expect(spans(diaryOf(record, "2026-12", [november, mark("gone", 2)]))).toEqual([[1, 1]]);
});

test("days without reading are counted between entries, and a day with a book since removed is not one", () => {
  const record = december({ a: { 1: 10, 10: 10 }, gone: { 4: 10, 5: 10 } }, { gone: ["gone"] });
  const entries = diaryOf(record, "2026-12", []);
  // The latest first: what lay idle after the first of the month is said above it.
  expect(entries.map(({ idle }) => idle)).toEqual([0, 6]);
});

test("every book of a day is in one sentence: begun, read, finished, or leafed through", () => {
  const record = december(
    { a: { 1: 10, 5: 30 }, b: { 5: 20 }, c: { 5: 10 }, d: { 5: 1 }, e: { 1: 10, 5: 1 } },
    { finished: { a: 5, c: 5, e: 5 } },
  );
  const [day] = diaryOf(record, "2026-12", []);
  expect(linesOf(record, day!)).toEqual([
    { says: "finished", bookId: "a", ms: 30 * MINUTE },
    { says: "began", bookId: "b", ms: 20 * MINUTE },
    { says: "beganAndFinished", bookId: "c", ms: 10 * MINUTE },
    { says: "finishedOnly", bookId: "e" },
    { says: "alsoLeafed", bookIds: ["d"] },
  ]);
  const glances = december({ a: { 5: 1 }, b: { 5: 1 } });
  expect(linesOf(glances, diaryOf(glances, "2026-12", [])[0]!)).toEqual([{ says: "leafed", bookIds: ["a", "b"] }]);
});

test("a month is read from its first moment to that of the next, over the turn of a year and a change of clocks", () => {
  expect(boundsOf("2026-12")).toEqual({ from: new Date(2026, 11, 1), to: new Date(2027, 0, 1) });
  expect(countDays("2026-03-01", "2026-04-30")).toBe(61);
  expect(countDays("2026-03-08", "2026-03-08")).toBe(1);
});
