/** A month of the record written down as a diary: what there is to say of which days. */
import type { Annotation } from "@/features/annotations";
import { localDayKey } from "@/features/reader/runtime";
import { finishedIn, LEAFED_MS, shiftDay, type DayReading, type ReadingRecord } from "./reading-record";

export type DiaryEntry = {
  /** One day, or the days in a row with one book and nothing else to say. */
  from: string;
  to: string;
  /** What was read, the longest first. */
  readings: readonly DayReading[];
  /** The books finished that day, whether or not any time was recorded for them. */
  finished: readonly string[];
  /** What was marked, in the order it was. */
  marks: readonly Annotation[];
  /** Days without any reading between this entry and the one after it in time. */
  idle: number;
};

/** What a line of an entry says about its books. */
export type DiaryLine =
  | { says: "days"; bookId: string; ms: number; count: number }
  | { says: "began" | "read" | "finished" | "beganAndFinished"; bookId: string; ms: number }
  | { says: "finishedOnly"; bookId: string }
  | { says: "leafed" | "alsoLeafed"; bookIds: string[] };

export const dayOfMark = (mark: Pick<Annotation, "createdAt">) => localDayKey(Date.parse(mark.createdAt));

/** How many days `from` to `to` are, both counted. */
export function countDays(from: string, to: string): number {
  let count = 1;
  for (let day = from; day < to; day = shiftDay(day, 1)) count += 1;
  return count;
}

/** The marks of a month by day; one in a book no longer in the library went with it. */
function marksByDay(record: ReadingRecord, month: string, marks: readonly Annotation[]): Map<string, Annotation[]> {
  const byDay = new Map<string, Annotation[]>();
  for (const mark of marks) {
    const day = dayOfMark(mark);
    if (!day.startsWith(month) || !record.books.has(mark.bookId)) continue;
    const others = byDay.get(day);
    if (others) others.push(mark);
    else byDay.set(day, [mark]);
  }
  return byDay;
}

/** Whether a day says no more than that one book was read on, and so can be told with the days beside it. */
function isPlain(record: ReadingRecord, day: string, { readings, finished, marks }: DiaryEntry): boolean {
  return (
    readings.length === 1 &&
    readings[0]!.ms >= LEAFED_MS &&
    record.begun.get(readings[0]!.bookId) !== day &&
    finished.length === 0 &&
    marks.length === 0
  );
}

/**
 * The entries of a month, the latest first. A day is in it that something was
 * read on, or marked, or finished; days in a row with one book and nothing
 * else to say are one entry.
 */
export function diaryOf(record: ReadingRecord, month: string, marks: readonly Annotation[]): DiaryEntry[] {
  const marked = marksByDay(record, month, marks);
  const finishedDays = finishedIn(record, month).map((bookId) => record.finished.get(bookId)!);
  const days = new Set([
    ...[...record.days.keys()].filter((day) => day.startsWith(month)),
    ...marked.keys(),
    ...finishedDays,
  ]);

  const entries: DiaryEntry[] = [];
  let plainBefore = false;
  for (const day of [...days].sort()) {
    const entry: DiaryEntry = {
      from: day,
      to: day,
      readings: record.days.get(day) ?? [],
      finished: record.finishedOn.get(day) ?? [],
      marks: marked.get(day) ?? [],
      idle: 0,
    };
    const plain = isPlain(record, day, entry);
    const before = entries.at(-1);
    const [reading] = entry.readings;
    const [sofar] = before?.readings ?? [];
    if (before && plain && plainBefore && shiftDay(before.to, 1) === day && sofar!.bookId === reading!.bookId) {
      before.to = day;
      before.readings = [{ bookId: reading!.bookId, ms: sofar!.ms + reading!.ms }];
    } else {
      if (before) before.idle = idleBetween(record, before.to, day);
      entries.push(entry);
    }
    plainBefore = plain;
  }
  return entries.reverse();
}

/** The days between two on which nothing was read, not even a book that is gone. */
function idleBetween(record: ReadingRecord, from: string, to: string): number {
  let count = 0;
  for (let day = shiftDay(from, 1); day < to; day = shiftDay(day, 1)) if (!record.removed.has(day)) count += 1;
  return count;
}

/** The sentences of an entry. Every book of it is in exactly one. */
export function linesOf(record: ReadingRecord, { from, to, readings, finished }: DiaryEntry): DiaryLine[] {
  if (from !== to) {
    const [{ bookId, ms }] = readings as [DayReading];
    return [{ says: "days", bookId, ms, count: countDays(from, to) }];
  }
  const long = readings.filter(({ ms }) => ms >= LEAFED_MS);
  const told = new Set(long.map(({ bookId }) => bookId));
  const lines = long.map(({ bookId, ms }): DiaryLine => {
    const began = record.begun.get(bookId) === from;
    const done = finished.includes(bookId);
    return { says: done ? (began ? "beganAndFinished" : "finished") : began ? "began" : "read", bookId, ms };
  });
  for (const bookId of finished) {
    if (told.has(bookId)) continue;
    told.add(bookId);
    lines.push({ says: "finishedOnly", bookId });
  }
  const leafed = readings.map(({ bookId }) => bookId).filter((bookId) => !told.has(bookId));
  if (leafed.length) lines.push({ says: lines.length ? "alsoLeafed" : "leafed", bookIds: leafed });
  return lines;
}

/** The entry a day of the month is told in. */
export const entryOf = (entries: readonly DiaryEntry[], day: string) =>
  entries.find(({ from, to }) => from <= day && day <= to);

/** The first moment of a month and of the one after it, where the reader is. */
export function boundsOf(month: string): { from: Date; to: Date } {
  const [year, number] = month.split("-").map(Number);
  return { from: new Date(year!, number! - 1, 1), to: new Date(year!, number!, 1) };
}
