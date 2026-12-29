/**
 * The record, the diary and the books of a year, over libraries and histories
 * nobody would write down: dozens of books read on the same days, for hours or
 * for seconds, finished, marked, removed since, on clocks years apart.
 *
 * specs/stats/diary.qnt checks the same rules for every short log, the store's
 * projections included; here the page's own functions run over long ones.
 */
import { expect, test } from "bun:test";
import fc from "fast-check";
import type { Annotation } from "@/features/annotations";
import type { LibraryBook } from "@/features/library";
import { emptyBookStats, type ReadingStatsStore } from "@/features/reader/lib/reading-stats";
import { countDays, dayOfMark, diaryOf, entryOf, linesOf } from "./diary";
import {
  besidePeriod,
  booksOfYear,
  dateOfKey,
  daysIn,
  finishedIn,
  isYear,
  LEAFED_MS,
  lastDay,
  monthOfDay,
  monthsOf,
  readingIn,
  readingRecord,
  removedIn,
  shiftDay,
  shiftMonth,
  timeIn,
  totalMs,
  yearOfDay,
  type ReadingRecord,
} from "./reading-record";

/** Histories tried. The nightly run raises it. */
const histories = { numRuns: Number(process.env.STATS_HISTORIES ?? 300) };

const TODAY = "2026-12-29";
const day = fc.oneof(
  // Most of it within a few weeks, where days meet; some of it anywhere.
  { weight: 5, arbitrary: fc.integer({ min: 0, max: 45 }).map((ago) => shiftDay(TODAY, -ago)) },
  { weight: 1, arbitrary: fc.integer({ min: -40, max: 900 }).map((ago) => shiftDay(TODAY, -ago)) },
);
const time = fc.oneof(
  fc.integer({ min: 0, max: 3 * LEAFED_MS }),
  // Long ones that are often the same: a tie is no rarity.
  fc.constantFrom(LEAFED_MS, 600_000, 1_800_000),
  fc.integer({ min: 1, max: 20 * 3_600_000 }),
);

type History = { store: ReadingStatsStore; library: LibraryBook[]; marks: Annotation[] };
const history: fc.Arbitrary<History> = fc
  .record({
    books: fc.array(
      fc.record({
        read: fc.array(fc.tuple(day, time), { maxLength: 25 }),
        state: fc.oneof(
          fc.constant({ readingStatus: "reading", finishedAt: null }),
          fc.constant({ readingStatus: "finished", finishedAt: null }),
          day.map((on) => ({ readingStatus: "finished", finishedAt: dateOfKey(on).toISOString() })),
        ),
        removed: fc.boolean(),
      }),
      { maxLength: 30 },
    ),
    marks: fc.array(fc.tuple(fc.nat(), day), { maxLength: 40 }),
  })
  .map(({ books, marks }) => {
    const id = (index: number) => `book-${index}`;
    const library = books.flatMap(({ state, removed }, index) =>
      removed ? [] : [{ id: id(index), title: id(index), ...state } as LibraryBook],
    );
    return {
      store: Object.fromEntries(
        books.map(({ read }, index) => [id(index), { ...emptyBookStats(id(index)), daily: Object.fromEntries(read) }]),
      ),
      library,
      marks: library.length
        ? marks
            .map(
              ([nth, on], index) =>
                ({
                  id: `mark-${index}`,
                  bookId: library[nth % library.length]!.id,
                  createdAt: dateOfKey(on).toISOString(),
                }) as Annotation,
            )
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        : [],
    };
  });

const recordOf = ({ store, library, marks }: History) =>
  readingRecord(
    store,
    library,
    dateOfKey(TODAY).getTime(),
    marks.length ? { first: dayOfMark(marks[0]!), last: dayOfMark(marks.at(-1)!) } : null,
  );

/** Every month the page leads to, as its arrows and its list do. */
function monthsLedTo(record: ReadingRecord): string[] {
  const months: string[] = [];
  let year: string | null = yearOfDay(lastDay(record));
  for (; year; year = besidePeriod(record, year, -1)) months.unshift(...monthsOf(record, year));
  return months;
}

const holdsFor = (rule: (record: ReadingRecord, history: History) => void) =>
  fc.assert(
    fc.property(history, (given) => {
      const record = recordOf(given);
      if (record) rule(record, given);
      else {
        expect(given.marks).toEqual([]);
        expect(
          Object.values(given.store)
            .flatMap(({ daily }) => Object.values(daily))
            .filter((ms) => ms > 0),
        ).toEqual([]);
      }
    }),
    histories,
  );

test("all the time there is, is told in the months and in the years, once, of the library or of what left it", () => {
  holdsFor((record, { store }) => {
    const all = Object.values(store).flatMap(({ daily }) => Object.values(daily));
    const sum = (periods: string[]) =>
      periods.reduce((ms, period) => ms + timeIn(record, period) + removedIn(record, period), 0);
    const recorded = all.reduce((ms, each) => ms + each, 0);
    const months = monthsLedTo(record);
    expect(sum(months)).toBe(recorded);
    expect(sum([...new Set(months.map(yearOfDay))])).toBe(recorded);
    for (const month of months) {
      const readings = readingIn(record, month);
      expect(totalMs(readings)).toBe(timeIn(record, month));
      expect(new Set(readings.flatMap(({ days }) => days))).toEqual(new Set(daysIn(record, month)));
    }
  });
});

test("the diary of a month tells each day, mark and finished book once, the latest first", () => {
  holdsFor((record, { marks, store }) => {
    for (const month of monthsLedTo(record)) {
      const entries = diaryOf(record, month, marks);
      const inMonth = marks.filter((mark) => dayOfMark(mark).startsWith(month));
      expect(entries.flatMap((entry) => entry.marks.map(({ id }) => id)).sort()).toEqual(
        inMonth.map(({ id }) => id).sort(),
      );
      expect(entries.flatMap(({ finished }) => finished).sort()).toEqual(finishedIn(record, month).sort());
      expect(entries.reduce((ms, { readings }) => ms + totalMs(readings), 0)).toBe(timeIn(record, month));
      for (const [index, entry] of entries.entries()) {
        expect(entry.from <= entry.to && entry.from.startsWith(month) && entry.to.startsWith(month)).toBe(true);
        const next = entries[index - 1];
        if (next) {
          expect(entry.to < next.from).toBe(true);
          // Days said to be without reading were.
          let idle = 0;
          for (let on = shiftDay(entry.to, 1); on < next.from; on = shiftDay(on, 1)) {
            const read = Object.values(store).some(({ daily }) => (daily[on] ?? 0) > 0);
            if (!read) idle += 1;
          }
          expect(entry.idle).toBe(idle);
        }
        // A run is of one book, read on every day of it.
        if (entry.from !== entry.to)
          for (let on = entry.from; on <= entry.to; on = shiftDay(on, 1))
            expect(record.days.get(on)!.map(({ bookId }) => bookId)).toEqual([entry.readings[0]!.bookId]);
        // The page can be led to any day of it.
        expect(entryOf(entries, entry.to)).toBe(entry);
      }
      for (const on of daysIn(record, month)) expect(entryOf(entries, on)).toBeDefined();
    }
  });
});

test("the sentences of an entry name each of its books once", () => {
  holdsFor((record, { marks }) => {
    for (const month of monthsLedTo(record))
      for (const entry of diaryOf(record, month, marks)) {
        const lines = linesOf(record, entry);
        const named = lines.flatMap((line) => ("bookIds" in line ? line.bookIds : [line.bookId]));
        const books = new Set([...entry.readings.map(({ bookId }) => bookId), ...entry.finished]);
        expect(named).toHaveLength(books.size);
        expect(new Set(named)).toEqual(books);
        for (const line of lines) if (line.says === "days") expect(line.count).toBe(countDays(entry.from, entry.to));
      }
  });
});

test("the books of a year are those read or finished in it, less those only leafed through", () => {
  holdsFor((record) => {
    for (const year of new Set(monthsLedTo(record).map(yearOfDay))) {
      const { books, leafed } = booksOfYear(record, year);
      const all = new Set([...readingIn(record, year).map(({ bookId }) => bookId), ...finishedIn(record, year)]);
      expect(books.length + leafed).toBe(all.size);
      expect(books.every(({ bookId }) => all.has(bookId))).toBe(true);
      if (all.size) expect(books.length).toBeGreaterThan(0);
      for (const bookId of finishedIn(record, year)) expect(books.some((book) => book.bookId === bookId)).toBe(true);
    }
  });
});

test("every device tells the same, whatever order its rows come in", () => {
  fc.assert(
    fc.property(
      history.chain((given) =>
        fc.tuple(
          fc.constant(given),
          fc.shuffledSubarray(Object.entries(given.store), { minLength: Object.keys(given.store).length }),
          fc.shuffledSubarray(given.library, { minLength: given.library.length }),
        ),
      ),
      ([given, rows, library]) => {
        const [here, there] = [recordOf(given), recordOf({ ...given, store: Object.fromEntries(rows), library })];
        expect(there === null).toBe(here === null);
        if (!here || !there) return;
        expect([...there.days]).toEqual([...here.days]);
        for (const month of monthsLedTo(here))
          expect(diaryOf(there, month, given.marks)).toEqual(diaryOf(here, month, given.marks));
        for (const year of new Set(monthsLedTo(here).map(yearOfDay)))
          expect(booksOfYear(there, year)).toEqual(booksOfYear(here, year));
      },
    ),
    histories,
  );
});

test("the page leads from the first thing there is to the last, month by month, and nowhere else", () => {
  holdsFor((record, { marks }) => {
    const months = monthsLedTo(record);
    for (const [index, month] of months.entries()) {
      expect(besidePeriod(record, month, 1)).toBe(months[index + 1] ?? null);
      expect(besidePeriod(record, month, -1)).toBe(months[index - 1] ?? null);
      expect(isYear(month)).toBe(false);
      if (index) expect(shiftMonth(months[index - 1]!, 1)).toBe(month);
    }
    const told = [
      ...record.days.keys(),
      ...record.removed.keys(),
      ...record.finishedOn.keys(),
      ...marks.map(dayOfMark),
    ];
    for (const on of told) expect(months).toContain(monthOfDay(on));
  });
});
