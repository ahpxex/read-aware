/**
 * The stats page as the desktop app runs it: `StatsWorkspace` with the app's
 * reading time (`readingStatsAtom`, read from the store at boot and again when
 * it changes) and the marks of the month shown, over the real IPC layer. Only
 * the native store answers.
 */
import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { AppError, ERR_DB_LOCKED } from "@read-aware/core";
import { wait } from "@read-aware/ui/testing";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import type { Annotation } from "@/features/annotations";
import type { LibraryBook } from "@/features/library";
import { emitAppEvent } from "@/platform/app-events";
import type { ReadingTimeWire } from "@/platform/interim-projections";
import { readingStatsAtom, readingStatsLoadFailureAtom, reloadReadingStats } from "@/state/ui";
import { monthChartShownAtom } from "../state/month-chart";
import { statsPlaceAtom } from "../state/stats-place";
import { StatsWorkspace } from "./StatsWorkspace";

const HOUR = 60 * 60 * 1000;
const NOW = new Date(2026, 11, 29, 20);

let app: AppDom;
beforeEach(async () => {
  setSystemTime(NOW);
  app = await installAppDom();
  app.native.answer("annotations_made", []).answer("annotations_made_span", null).answer("set_kv", null);
  const store = getDefaultStore();
  store.set(readingStatsAtom, {});
  store.set(readingStatsLoadFailureAtom, null);
  store.set(statsPlaceAtom, { period: null, scroll: 0 });
  store.set(monthChartShownAtom, false);
});
afterEach(async () => {
  await app.cleanup();
  setSystemTime();
});

const books = [
  { id: "walden", title: "Walden", author: "Henry David Thoreau", readingStatus: "reading", progressPercent: 40 },
  {
    id: "emma",
    title: "Emma",
    author: "Jane Austen",
    readingStatus: "finished",
    progressPercent: 100,
    finishedAt: new Date(2026, 11, 5, 21).toISOString(),
  },
] as LibraryBook[];

/** Reading on these days, in hours. */
function wire(read: Record<string, Record<string, number>>): ReadingTimeWire {
  const daily = Object.entries(read).flatMap(([bookId, days]) =>
    Object.entries(days).map(([localDay, hours]) => ({ bookId, localDay, ms: hours * HOUR })),
  );
  return {
    totals: Object.keys(read).map((bookId) => ({
      bookId,
      totalMs: daily.filter((row) => row.bookId === bookId).reduce((sum, { ms }) => sum + ms, 0),
      firstStartedAt: null,
      lastReadAt: null,
    })),
    daily,
    hourly: [],
    open: [],
  };
}

const HISTORY = wire({
  walden: { "2026-12-05": 1, "2026-12-27": 1, "2026-12-28": 2, "2026-11-30": 1 },
  emma: { "2026-12-05": 2, "2025-12-31": 1 },
});

const mark = (fields: Partial<Annotation>) => ({
  cfiRange: null,
  chapterHref: null,
  createdAt: new Date(2026, 11, 5, 21).toISOString(),
  updatedAt: NOW.toISOString(),
  ...fields,
});

async function show(
  read = HISTORY,
  {
    library = books,
    onOpenBook = () => {},
  }: { library?: LibraryBook[]; onOpenBook?: (book: LibraryBook) => void } = {},
) {
  app.native.answer("reading_time_load", read);
  await act(async () => reloadReadingStats());
  await app.render(<StatsWorkspace books={library} onOpenBook={onOpenBook} />);
  await act(() => wait(0));
}

const button = (name: string | RegExp) => app.screen.getByRole("button", { name });
const heading = (name: string | RegExp) => app.screen.getByRole("heading", { name });
/** What the diary says, an entry a line; its blocks have no role to be found by. */
const diary = () =>
  app.screen
    .getAllByRole("listitem")
    .map((entry) =>
      [...entry.querySelectorAll("h3, p, blockquote, figcaption")]
        .map((block) => block.textContent!.replace(/\s+/g, " ").trim())
        .join(" | "),
    );
async function open(period: string) {
  await app.user.click(button(period));
  await act(() => wait(0));
}

test("the page opens on the latest year: its months, its books, and a way to each month", async () => {
  await show();
  expect(heading("Stats")).toBeDefined();
  expect(heading("2026")).toBeDefined();
  expect(app.screen.getByText("Read on 4 days, 7h in all. The most was in December, 6h.")).toBeDefined();
  expect(button("Emma 1 day · 2h Finished Dec 5")).toBeDefined();
  expect(button("Walden 4 days · 5h 40% read")).toBeDefined();
  await app.user.click(button("November 1h"));
  expect(heading("November 2026")).toBeDefined();
  await app.user.click(button("Whole year"));
  await app.user.click(button("Previous year"));
  expect(heading("2025")).toBeDefined();
  // The record begins with its last day.
  expect(button("December 1h")).toBeDefined();
  expect(app.screen.queryByRole("button", { name: /^November/ })).toBeNull();
  expect(button("Previous year").hasAttribute("disabled")).toBe(true);
});

test("a month is written down day by day, and a book named in it is opened", async () => {
  const opened = mock();
  await show(HISTORY, { onOpenBook: opened });
  await open("Dec");
  expect(diary()).toEqual([
    "28 from 27 | 2 days in a row with “Walden”, 3h in all.",
    "21 days without reading. | 5 Sat | Finished “Emma”, 2h on the last day. Read “Walden”, 1h.",
  ]);
  await app.user.click(app.screen.getByRole("link", { name: "“Emma”" }));
  expect(opened).toHaveBeenLastCalledWith(books[1]);
  app.screen.getAllByRole("link", { name: "“Walden”" })[0]!.focus();
  await app.user.keyboard("{Enter}");
  expect(opened).toHaveBeenLastCalledWith(books[0]);
});

test("what was marked is told on the day it was, a day nothing was read on included", async () => {
  app.native
    .answer("annotations_made_span", { first: new Date(2024, 1, 3).toISOString(), last: NOW.toISOString() })
    .answer("annotations_made", [
      mark({ id: "1", bookId: "emma", type: "highlight", text: "Badly done, Emma!" }),
      mark({
        id: "2",
        bookId: "walden",
        type: "note",
        text: "Simplify, simplify.",
        content: "Twice is once too many.",
        createdAt: new Date(2026, 11, 9).toISOString(),
      }),
    ]);
  await show();
  await open("Dec");
  // The whole of that month where the reader is.
  expect(app.native.callsTo("annotations_made").at(-1)).toEqual({
    from: new Date(2026, 11, 1).toISOString(),
    to: new Date(2027, 0, 1).toISOString(),
  });
  expect(diary()[1]).toBe("17 days without reading. | 9 Wed | Simplify, simplify. | Twice is once too many. | Walden");
  expect(diary()[2]).toEndWith("Read “Walden”, 1h. | Badly done, Emma! | Emma");
  // The page leads back to the first mark, long before anything was read here.
  await app.user.click(button("Whole year"));
  for (const year of ["2025", "2024"]) {
    await app.user.click(button("Previous year"));
    expect(heading(year)).toBeDefined();
  }
  expect(button("Previous year").hasAttribute("disabled")).toBe(true);
});

test("a mark made by a sync while the page is open appears on it", async () => {
  await show();
  await open("Dec");
  app.native.answer("annotations_made", [
    mark({ id: "1", bookId: "emma", type: "highlight", text: "Badly done, Emma!" }),
  ]);
  await act(async () => emitAppEvent("projections-invalidated", { source: "remote" }, "system"));
  expect(await app.screen.findByText("Badly done, Emma!")).toBeDefined();
});

test("a day with many marks shows the first of them, and the rest when asked", async () => {
  app.native.answer(
    "annotations_made",
    Array.from({ length: 9 }, (_, index) =>
      mark({ id: `${index}`, bookId: "emma", type: "highlight", text: `Passage ${index + 1}.` }),
    ),
  );
  await show();
  await open("Dec");
  expect(app.screen.getAllByText(/^Passage/)).toHaveLength(6);
  await app.user.click(button("3 more"));
  expect(app.screen.getAllByText(/^Passage/)).toHaveLength(9);
});

test("marks that could not be read say so, with the days there all the same, and are read again", async () => {
  await show();
  app.native.fail("annotations_made", "db/locked", "database is locked");
  await open("Dec");
  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("Couldn’t read what you marked this month");
  expect(alert.textContent).not.toContain("database is locked");
  expect(diary()).toHaveLength(2);

  app.native.answer("annotations_made", []);
  await app.user.click(button("Try again"));
  await act(() => wait(0));
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("the chart draws the month, tells of a day pointed at, leads to it, and stays as it was left", async () => {
  await show();
  await open("Dec");
  expect(button("Chart").getAttribute("aria-expanded")).toBe("false");
  await app.user.click(button("Chart"));
  expect(app.screen.getByText("Read on 3 days, 6h in all. The longest was December 5, 3h.")).toBeDefined();
  // The longest read of the day first; a day without reading is no button.
  const fifth = button("Saturday, December 5, 3h, Emma and Walden");
  expect(app.screen.queryByRole("button", { name: /December 6/ })).toBeNull();
  await app.user.hover(fifth);
  expect(app.screen.getByText(/^Saturday, December 5: 3h/).textContent).toBe(
    "Saturday, December 5: 3h, “Emma” and “Walden”.",
  );
  // The first of two days told together leads to them.
  await app.user.click(button("Sunday, December 27, 1h, Walden"));
  expect(app.document.activeElement?.textContent).toContain("2 days in a row");

  await app.render(<div />);
  await app.render(<StatsWorkspace books={books} onOpenBook={() => {}} />);
  await act(() => wait(0));
  expect(heading("December 2026")).toBeDefined();
  expect(button("Hide chart").getAttribute("aria-expanded")).toBe("true");
});

test("the months go back to the first there is and on to the present one", async () => {
  await show();
  await open("Dec");
  expect(button("Next month").hasAttribute("disabled")).toBe(true);
  await app.user.click(button("Previous month"));
  expect(heading("November 2026")).toBeDefined();
  await app.user.click(button("Previous month"));
  await act(() => wait(0));
  expect(app.screen.getByText("Nothing was read this month.")).toBeDefined();
  // There is nothing to draw.
  expect(app.screen.queryByRole("button", { name: "Chart" })).toBeNull();
  for (let back = 0; back < 10; back += 1) await app.user.click(button("Previous month"));
  expect(heading("December 2025")).toBeDefined();
  expect(button("Previous month").hasAttribute("disabled")).toBe(true);
});

test("a new year just begun does not hide the one before it", async () => {
  setSystemTime(new Date(2027, 0, 1, 9));
  await show();
  expect(heading("2026")).toBeDefined();
  await app.user.click(button("Next year"));
  expect(app.screen.getByText("Nothing was read this year.")).toBeDefined();
  expect(button("Next year").hasAttribute("disabled")).toBe(true);
});

test("time of a removed book is said once, apart from every figure, and its days are not called idle", async () => {
  await show(HISTORY, { library: [books[0]!] });
  expect(app.screen.getByText("Read on 4 days, 5h in all. The most was in December, 4h.")).toBeDefined();
  expect(app.screen.getByText("Another 2h went to books no longer in your library.")).toBeDefined();
  await show(wire({ gone: { "2026-12-05": 1 } }));
  await open("Dec");
  expect(app.screen.getByText("Another 1h went to books no longer in your library.")).toBeDefined();
  expect(app.screen.queryByText("Nothing was read this month.")).toBeNull();
});

test("a book on the page now counts with the time not yet closed", async () => {
  await show({
    ...HISTORY,
    open: [{ bookId: "walden", localDay: "2026-12-29", localHour: 19, ms: HOUR, startedAt: 1, lastAt: 2 }],
  });
  await open("Dec");
  expect(diary()[0]).toBe("29 from 27 | 3 days in a row with “Walden”, 4h in all.");
});

test("reading time the store could not read at launch is an error with a retry, never 'no reading yet'", async () => {
  // The launch read failed: the app holds no reading time it can trust.
  getDefaultStore().set(readingStatsLoadFailureAtom, {
    error: new AppError(ERR_DB_LOCKED, "database is locked", { retryable: true }),
  });
  await app.render(<StatsWorkspace books={books} onOpenBook={() => {}} />);

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("Couldn’t read your reading time");
  expect(alert.textContent).not.toContain("database is locked");
  expect(app.screen.queryByText("No reading yet")).toBeNull();

  app.native.answer("reading_time_load", HISTORY);
  await app.user.click(button("Try again"));

  expect(await app.screen.findByRole("heading", { name: "2026" })).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("a reread that fails after the reading time was read keeps the stats on the page", async () => {
  await show();
  // A library change reads the reading time again; this time the store is busy.
  app.native.fail("reading_time_load", "db/locked", "database is locked");
  await act(async () => emitAppEvent("library-changed", {}, "system"));
  await act(() => wait(0));

  expect(heading("2026")).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
  expect(app.native.callsTo("reading_time_load")).toHaveLength(2);
});

test("with nothing read, marked or finished there is nothing to tell; a mark alone is a beginning", async () => {
  await show(wire({}), { library: [books[0]!] });
  expect(heading("No reading yet")).toBeDefined();
  expect(app.screen.queryByRole("navigation")).toBeNull();

  const made = new Date(2026, 10, 3).toISOString();
  app.native.answer("annotations_made_span", { first: made, last: made });
  await act(async () => emitAppEvent("projections-invalidated", { source: "remote" }, "system"));
  expect(await app.screen.findByRole("heading", { name: "2026" })).toBeDefined();
});
