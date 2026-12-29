/**
 * The stats page as the desktop app runs it: `StatsWorkspace` with the app's
 * reading-time projection (`readingStatsAtom`, read from the store at boot and
 * again on library changes) and the marks of an opened day, over the real IPC
 * layer. Only the native store answers (`reading_time_load`, `annotations_made`).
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
import { statsPlaceAtom } from "../state/stats-place";
import { StatsWorkspace } from "./StatsWorkspace";

const HOUR = 60 * 60 * 1000;
const NOW = new Date(2026, 11, 29, 20);

let app: AppDom;
beforeEach(async () => {
  setSystemTime(NOW);
  app = await installAppDom();
  app.native.answer("annotations_made", []);
  const store = getDefaultStore();
  store.set(readingStatsAtom, {});
  store.set(readingStatsLoadFailureAtom, null);
  store.set(statsPlaceAtom, { view: "month", month: null, day: null, year: null, book: null });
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
  };
}

const HISTORY = wire({
  walden: { "2026-12-05": 1, "2026-12-28": 2, "2026-11-30": 1 },
  emma: { "2026-12-05": 2, "2025-12-31": 1 },
});

async function show(read = HISTORY, onOpenBook: (book: LibraryBook) => void = () => {}) {
  app.native.answer("reading_time_load", read);
  await act(async () => reloadReadingStats());
  await app.render(<StatsWorkspace books={books} onOpenBook={onOpenBook} />);
}

const button = (name: string | RegExp) => app.screen.getByRole("button", { name });
const heading = (name: string) => app.screen.getByRole("heading", { name });

test("a month says what was read in it, and each day which books", async () => {
  await show();
  expect(heading("Stats")).toBeDefined();
  expect(heading("December 2026")).toBeDefined();
  expect(app.screen.getByText("Read on 2 days, 5h in all. Finished “Emma”.")).toBeDefined();
  // The longest read of the day first.
  expect(button("Saturday, December 5, 3h, Emma and Walden")).toBeDefined();
  expect(button("Monday, December 28, 2h, Walden")).toBeDefined();
  expect(app.screen.queryByRole("button", { name: /December 6/ })).toBeNull();
  expect(button("Walden 2 days · 3h 40% read")).toBeDefined();
  expect(button("Emma 1 day · 2h Finished Dec 5")).toBeDefined();
});

test("a day opened shows its books, what it finished and what was marked on it, and closes again", async () => {
  const mark = (fields: Partial<Annotation>) => ({
    cfiRange: null,
    chapterHref: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...fields,
  });
  app.native.answer("annotations_made", [
    mark({ id: "1", bookId: "emma", type: "highlight", text: "Badly done, Emma!" }),
    mark({ id: "2", bookId: "walden", type: "note", text: "Simplify, simplify.", content: "Twice is once too many." }),
  ]);
  const opened = mock();
  await show(HISTORY, opened);
  await app.user.click(button(/^Saturday, December 5/));

  expect(heading("Saturday, December 5")).toBeDefined();
  expect(button(/^Saturday, December 5/).getAttribute("aria-pressed")).toBe("true");
  expect(await app.screen.findByText("Badly done, Emma!")).toBeDefined();
  expect(app.screen.getByText("Twice is once too many.")).toBeDefined();
  // The whole of that day where the reader is.
  expect(app.native.callsTo("annotations_made").at(-1)).toEqual({
    from: new Date(2026, 11, 5).toISOString(),
    to: new Date(2026, 11, 6).toISOString(),
  });

  await app.user.click(button("Emma 2h Finished this day"));
  expect(opened).toHaveBeenCalledWith(books[1]);

  await app.user.click(button(/^Saturday, December 5/));
  expect(heading("Read this month")).toBeDefined();
  expect(app.screen.queryByText("Badly done, Emma!")).toBeNull();
});

test("marks that could not be read say so, and are read again", async () => {
  await show();
  app.native.fail("annotations_made", "db/locked", "database is locked");
  await app.user.click(button(/^Saturday, December 5/));
  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).not.toContain("database is locked");
  // The day itself is there.
  expect(button("Walden 1h")).toBeDefined();

  app.native.answer("annotations_made", []);
  await app.user.click(button("Try again"));
  await wait(0);
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("the months go back to the first with reading and on to the present one", async () => {
  await show();
  expect(button("Next month").hasAttribute("disabled")).toBe(true);
  await app.user.click(button("Previous month"));
  expect(heading("November 2026")).toBeDefined();
  expect(app.screen.getByText("Read on 1 day, 1h in all.")).toBeDefined();
  await app.user.click(button("Previous month"));
  expect(app.screen.getByText("Nothing was read this month.")).toBeDefined();
  for (let back = 0; back < 9; back += 1) await app.user.click(button("Previous month"));
  await app.user.click(button("Previous month"));
  expect(heading("December 2025")).toBeDefined();
  expect(button("Previous month").hasAttribute("disabled")).toBe(true);
});

test("the page opens on the latest month with reading, not on an empty one just begun", async () => {
  setSystemTime(new Date(2027, 0, 1, 9));
  await show();
  expect(heading("December 2026")).toBeDefined();
  await app.user.click(button("Next month"));
  expect(heading("January 2027")).toBeDefined();
  expect(button("Next month").hasAttribute("disabled")).toBe(true);
});

test("a year piles up the books of each month; one picked is told of and opened, a month leads to its days", async () => {
  const opened = mock();
  await show(HISTORY, opened);
  await app.user.click(app.screen.getByRole("tab", { name: "Year" }));
  expect(heading("2026")).toBeDefined();
  expect(app.screen.getByText(/^2 books opened, 1 finished, 6h in all\./)).toBeDefined();
  expect(heading("Finished")).toBeDefined();
  expect(heading("Still reading")).toBeDefined();

  // Walden lies in two piles.
  const spines = app.screen.getAllByRole("button", { name: /^Walden, / });
  expect(spines).toHaveLength(2);
  await app.user.click(spines[0]!);
  for (const spine of spines) expect(spine.getAttribute("aria-pressed")).toBe("true");
  expect(app.screen.getByText(/^Nov 30 – Dec 28 · 3 days · 4h$/)).toBeDefined();
  await app.user.click(button("Open"));
  expect(opened).toHaveBeenCalledWith(books[0]);

  await app.user.click(button(/^Nov /));
  expect(app.screen.getByRole("tab", { name: "Month" }).getAttribute("aria-selected")).toBe("true");
  expect(heading("November 2026")).toBeDefined();
});

test("coming back from a book finds the day that was open", async () => {
  await show();
  await app.user.click(button("Previous month"));
  await app.user.click(button(/^Monday, November 30/));
  await app.render(<div />);
  await app.render(<StatsWorkspace books={books} onOpenBook={() => {}} />);
  expect(heading("Monday, November 30")).toBeDefined();
});

test("a book removed since keeps its days, without a name and without a way in", async () => {
  await show(wire({ gone: { "2026-12-05": 1 } }));
  expect(button("Saturday, December 5, 1h, A book no longer in your library")).toBeDefined();
  expect(app.screen.getByText("Read on 1 day, 1h in all.")).toBeDefined();
  expect(app.screen.queryByRole("button", { name: /^A book no longer/ })).toBeNull();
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

  expect(await app.screen.findByRole("heading", { name: "December 2026" })).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("a reread that fails after the reading time was read keeps the stats on the page", async () => {
  await show();
  // A library change reads the reading time again; this time the store is busy.
  app.native.fail("reading_time_load", "db/locked", "database is locked");
  await act(async () => emitAppEvent("library-changed", {}, "system"));
  await wait(0);

  expect(heading("December 2026")).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
  expect(app.native.callsTo("reading_time_load")).toHaveLength(2);
});

test("with nothing read there is nothing to count", async () => {
  await show(wire({}));
  expect(heading("No reading yet")).toBeDefined();
  expect(app.screen.queryByRole("tab")).toBeNull();
});
