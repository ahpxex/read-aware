/**
 * A reading session's writes as the desktop app makes them: a
 * `ReadingTraceCoordinator` over the app's reading-session store
 * (`readingTraceStore`: `platform/reading-session` and the IPC layer), with
 * only the native side answered (`reading_session_accrue`,
 * `reading_session_position`, `reading_sessions_pending`, and the device
 * identity the clock is read from). Closing the book is `retire()`: it
 * rejects when something read in the session did not reach the store.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ReadingSessionBucket, SessionPosition } from "@/platform/reading-session";
import { TEST_DEVICE } from "@tests/helpers/app-dom";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { ReadingTraceCoordinator } from "./reading-trace";
import { readingTraceStore } from "./reading-trace-runtime";

let native: NativeShell;
beforeEach(() => {
  native = installNativeShell().answer("local_device_get", TEST_DEVICE);
  // Nothing is left open to close when the book closes: what the close
  // reports is only what the session's own writes did.
  native.answer("reading_sessions_pending", []);
});
afterEach(() => native.restore());

const at = new Date(2026, 11, 21, 10, 5).getTime();

/** A bucket as the store returns it once it has noted a write. */
function bucket(patch: Partial<ReadingSessionBucket> = {}): ReadingSessionBucket {
  return {
    bookId: "book-dune",
    localDay: "2026-12-21",
    localHour: 10,
    ms: 0,
    startedAt: at,
    lastAt: at,
    progress: null,
    positionAt: null,
    positionCounter: null,
    ...patch,
  };
}

/** The store refuses the first write it is asked for and takes every later one. */
function refusingFirst(noted: (args: Record<string, unknown>) => ReadingSessionBucket) {
  let calls = 0;
  return (args: Record<string, unknown>) => {
    calls += 1;
    if (calls === 1) throw { code: "db/locked", message: "database is locked" };
    return noted(args);
  };
}

const position = (locator: string): SessionPosition => ({ locator, progressPercent: 40 });

test("a page turn the store refused, then a later one it noted, closes the book without a failure", async () => {
  native.answer(
    "reading_session_position",
    refusingFirst((args) =>
      bucket({ progress: args.progress as SessionPosition, positionAt: args.atEpochMs as number, positionCounter: 0 }),
    ),
  );
  const coordinator = new ReadingTraceCoordinator(readingTraceStore);
  const trace = coordinator.begin("session-1", "book-dune");

  trace.position(position("epubcfi(/6/4!/4/2)"), at);
  trace.position(position("epubcfi(/6/4!/4/8)"), at + 30_000);

  // The newer page turn is where the book was left, and the store has it.
  await expect(trace.retire()).resolves.toBeUndefined();
  const turns = native.callsTo("reading_session_position") as Array<{ progress: SessionPosition }>;
  expect(turns.map((args) => args.progress.locator)).toEqual(["epubcfi(/6/4!/4/2)", "epubcfi(/6/4!/4/8)"]);
});

test("reading time the store refused stays lost, so closing the book still reports it after later time was added", async () => {
  native.answer(
    "reading_session_accrue",
    refusingFirst((args) => bucket({ ms: args.deltaMs as number })),
  );
  const coordinator = new ReadingTraceCoordinator(readingTraceStore);
  const trace = coordinator.begin("session-1", "book-dune");

  trace.accrue(15_000, at);
  trace.accrue(15_000, at + 15_000);

  // Each tick adds its own time: the refused fifteen seconds are not in the store.
  await expect(trace.retire()).rejects.toMatchObject({ code: "db/locked" });
  const ticks = native.callsTo("reading_session_accrue") as Array<{ deltaMs: number }>;
  expect(ticks.map((args) => args.deltaMs)).toEqual([15_000, 15_000]);
});
