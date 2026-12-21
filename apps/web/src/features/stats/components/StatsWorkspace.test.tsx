/**
 * The stats page as the desktop app runs it: `StatsWorkspace` with its
 * annotation counts (`useAnnotationCounts`) and the app's reading-time
 * projection (`readingStatsAtom`, read from the store at boot and again on
 * library changes), over the real IPC layer. Only the native store answers
 * (`reading_time_load`, `annotation_counts`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { AppError, ERR_DB_LOCKED } from "@read-aware/core";
import { wait } from "@read-aware/ui/testing";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import type { LibraryBook } from "@/features/library";
import { emitAppEvent } from "@/platform/app-events";
import type { ReadingTimeWire } from "@/platform/interim-projections";
import { readingStatsAtom, readingStatsLoadFailureAtom, reloadReadingStats } from "@/state/ui";
import { StatsWorkspace } from "./StatsWorkspace";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  const store = getDefaultStore();
  store.set(readingStatsAtom, {});
  store.set(readingStatsLoadFailureAtom, null);
});
afterEach(() => app.cleanup());

const DAY = 24 * 60 * 60 * 1000;

/** Two hours of Walden, read yesterday. */
function waldenRead(now = Date.now()): ReadingTimeWire {
  const yesterday = now - DAY;
  const day = new Date(yesterday);
  const localDay = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  return {
    totals: [{ bookId: "walden", totalMs: 2 * 60 * 60 * 1000, firstStartedAt: yesterday, lastReadAt: yesterday }],
    daily: [{ bookId: "walden", localDay, ms: 2 * 60 * 60 * 1000 }],
    hourly: [{ bookId: "walden", localHour: day.getHours(), ms: 2 * 60 * 60 * 1000 }],
  };
}

const books = [{ id: "walden", title: "Walden", author: "Henry David Thoreau" }] as LibraryBook[];

test("reading time the store could not read at launch is an error with a retry, never 'no reading yet'", async () => {
  app.native.answer("annotation_counts", []);
  // The launch read failed: the app holds no reading time it can trust.
  getDefaultStore().set(readingStatsLoadFailureAtom, {
    error: new AppError(ERR_DB_LOCKED, "database is locked", { retryable: true }),
  });
  await app.render(<StatsWorkspace books={books} onOpenBook={() => {}} />);

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("Couldn't read your reading time");
  expect(alert.textContent).not.toContain("database is locked");
  expect(app.screen.queryByText("No reading yet")).toBeNull();

  app.native.answer("reading_time_load", waldenRead());
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));

  expect(await app.screen.findByRole("heading", { name: "Reading stats" })).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("a reread that fails after the reading time was read keeps the stats on the page", async () => {
  app.native.answer("annotation_counts", []);
  app.native.answer("reading_time_load", waldenRead());
  await act(async () => reloadReadingStats());
  await app.render(<StatsWorkspace books={books} onOpenBook={() => {}} />);
  await app.screen.findByRole("heading", { name: "Reading stats" });

  // A library change reads the reading time again; this time the store is busy.
  app.native.fail("reading_time_load", "db/locked", "database is locked");
  await act(async () => emitAppEvent("library-changed", {}, "system"));
  await wait(0);

  expect(app.screen.getByRole("heading", { name: "Reading stats" })).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
  expect(app.native.callsTo("reading_time_load")).toHaveLength(2);
});
