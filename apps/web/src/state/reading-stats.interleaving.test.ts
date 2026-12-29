/**
 * The reading time the pages show, with everything that changes it
 * overlapping: ticks of a book being read, its session closing, syncs, and the
 * reads of the store these ask for, some of which it refuses. The steps come
 * in an order fast-check picks.
 *
 * specs/stats/reading-time.qnt checks the rules for every order; here the
 * app's own state runs, over a store whose answers wait until the order lets
 * them through, and a broken order shrinks to the fewest steps.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import fc from "fast-check";
import { getDefaultStore } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { addReadingTime } from "@/features/reader/lib/reading-stats";
import { emitAppEvent } from "@/platform/app-events";
import { broadcastDomainEventDrafts } from "@/platform/domain-events";
import type { ReadingTimeWire } from "@/platform/interim-projections";
import { readingStatsAtom, readingStatsLoadFailureAtom } from "./ui";

/** Orders tried. The nightly run raises it. */
const orders = { numRuns: Number(process.env.STATS_INTERLEAVINGS ?? 500) };

const NOW = new Date(2026, 11, 29, 20).getTime();
const DAY = "2026-12-29";
const BOOKS = ["a", "b", "c"];
const TICK = 5_000;

type Times = Record<string, number>;
const plus = (times: Times, bookId: string, ms: number): Times => ({ ...times, [bookId]: (times[bookId] ?? 0) + ms });

/** `reading_time_*` and `reading_sessions_pending`. */
class Store {
  settled: Times = {};
  open: Times = {};
  wire(): ReadingTimeWire {
    return {
      totals: Object.entries(this.settled).map(([bookId, totalMs]) => ({
        bookId,
        totalMs,
        firstStartedAt: null,
        lastReadAt: null,
      })),
      daily: Object.entries(this.settled).map(([bookId, ms]) => ({ bookId, localDay: DAY, ms })),
      hourly: [],
      open: Object.entries(this.open).map(([bookId, ms]) => ({
        bookId,
        localDay: DAY,
        localHour: 20,
        ms,
        startedAt: NOW,
        lastAt: NOW,
      })),
    };
  }
  close(): string[] {
    const closed = Object.keys(this.open);
    for (const bookId of closed) this.settled = plus(this.settled, bookId, this.open[bookId]!);
    this.open = {};
    return closed;
  }
}

/** A read the order has not let through yet: the store answers, then the answer arrives. */
type Held = { answer: ((refused: boolean) => void) | null; arrive: () => void };

let app: AppDom;
let store: Store;
let held: Held[];

beforeAll(async () => {
  app = await installAppDom();
  app.native.answer("reading_time_load", () => {
    const reply = Promise.withResolvers<ReadingTimeWire>();
    let arrive = () => {};
    held.push({
      answer: (refused) => {
        const found = store.wire();
        arrive = () =>
          refused ? reply.reject({ code: "db/locked", message: "database is locked" }) : reply.resolve(found);
      },
      arrive: () => arrive(),
    });
    return reply.promise;
  });
});
afterAll(() => app.cleanup());

const page = getDefaultStore();
const shown = (): Times => {
  const times: Times = {};
  for (const { bookId, daily } of Object.values(page.get(readingStatsAtom))) if (daily[DAY]) times[bookId] = daily[DAY];
  return times;
};
/** Lets everything that follows from a step happen; what it reads of the store stays held. */
const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

type Step =
  | { step: "tick" | "sync"; book: number }
  | { step: "tickStored" | "close" | "told" }
  | { step: "answer"; refused: boolean }
  | { step: "arrive" };
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ step: fc.constantFrom("tick", "sync"), book: fc.nat({ max: 2 }) }) },
  { weight: 3, arbitrary: fc.record({ step: fc.constantFrom("tickStored", "close", "told") }) },
  // The store is busy now and then; the page keeps what it had.
  {
    weight: 2,
    arbitrary: fc.record({
      step: fc.constant("answer"),
      refused: fc.integer({ min: 0, max: 9 }).map((roll) => roll === 9),
    }),
  },
  { weight: 2, arbitrary: fc.record({ step: fc.constant("arrive") }) },
) as fc.Arbitrary<Step>;

async function run(steps: readonly Step[]): Promise<void> {
  store = new Store();
  held = [];
  page.set(readingStatsAtom, {});
  page.set(readingStatsLoadFailureAtom, null);
  const onTheWay: string[] = [];
  const untold: (() => void)[] = [];
  /** The last read was refused: the page is as it was, until it is told again. */
  let refusedLast = false;

  const close = () => {
    // What was ticked is stored first.
    for (const bookId of onTheWay.splice(0)) store.open = plus(store.open, bookId, TICK);
    const closed = store.close();
    if (closed.length)
      untold.push(() =>
        broadcastDomainEventDrafts(
          closed.map((bookId) => ({ type: "book.sessionRecorded", payload: { bookId, ms: TICK } }) as never),
        ),
      );
  };
  const arrive = (read: Held) => {
    read.answer?.(false);
    read.arrive();
    held.splice(held.indexOf(read), 1);
  };

  for (const each of steps) {
    if (each.step === "tick") {
      const bookId = BOOKS[each.book]!;
      page.set(readingStatsAtom, (previous) => addReadingTime(previous, bookId, TICK, NOW));
      onTheWay.push(bookId);
    } else if (each.step === "tickStored") {
      const bookId = onTheWay.shift();
      if (bookId) store.open = plus(store.open, bookId, TICK);
    } else if (each.step === "close") close();
    else if (each.step === "sync") {
      store.settled = plus(store.settled, BOOKS[each.book]!, 60_000);
      untold.push(() => emitAppEvent("library-changed", {}, "system"));
    } else if (each.step === "told") untold.shift()?.();
    else {
      const read = held.at(-1);
      if (read && each.step === "answer" && read.answer) {
        read.answer(each.refused);
        refusedLast = each.refused;
        read.answer = null;
      } else if (read && each.step === "arrive" && !read.answer) arrive(read);
    }
    await settle();

    // One read at a time: an older one cannot come after a newer.
    expect(held.length).toBeLessThanOrEqual(1);
    // Never more than was read.
    let all = store.settled;
    for (const [bookId, ms] of Object.entries(store.open)) all = plus(all, bookId, ms);
    for (const bookId of onTheWay) all = plus(all, bookId, TICK);
    for (const [bookId, ms] of Object.entries(shown())) expect(ms).toBeLessThanOrEqual(all[bookId] ?? 0);
  }

  // The reader closes the book, and all that is under way comes to its end.
  close();
  for (let turn = 0; (untold.length || held.length) && turn < 100; turn += 1) {
    untold.shift()?.();
    await settle();
    const read = held[0];
    if (read) {
      if (read.answer) refusedLast = false;
      arrive(read);
    }
    await settle();
  }
  expect(held).toEqual([]);
  if (!refusedLast) expect(shown()).toEqual(store.settled);
}

test("in any order, the pages show all that was read once nothing is under way, and never more", async () => {
  await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 40 }), run), orders);
});
