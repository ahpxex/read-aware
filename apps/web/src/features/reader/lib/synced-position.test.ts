import { describe, expect, test } from "bun:test";
import type { ReaderProgress } from "@/features/library/lib/library-types";
import type { TocEntry } from "./reader-types";
import {
  compareObservations,
  comparePlaces,
  decideSyncedPosition,
  newerObservation,
  offerReached,
  progressPlace,
  readerPlace,
  storedObservation,
  syncedPlace,
} from "./synced-position";

const chapter = (n: number) => `chapter${n}.xhtml`;
const cfi = (section: number, offset = 0) => `epubcfi(/6/${section * 2}!/4/2/1:${offset})`;
const at = (section: number, offset = 0, percent = section * 10): ReaderProgress => ({
  currentLocation: percent,
  totalLocations: 100,
  progressPercent: percent,
  cfi: cfi(section, offset),
  href: chapter(section),
});

const toc: TocEntry[] = [1, 2, 3].map((n) => ({
  id: String(n),
  href: chapter(n),
  label: ` Chapter ${n} `,
  depth: 0,
  spineIndex: n,
}));

describe("observations", () => {
  test("order by time, then counter, with a missing counter below any counted reading", () => {
    expect(compareObservations({ at: 2, counter: null }, { at: 1, counter: 9 })).toBeGreaterThan(0);
    expect(compareObservations({ at: 1, counter: 0 }, { at: 1, counter: null })).toBeGreaterThan(0);
    expect(compareObservations({ at: 1, counter: 1 }, { at: 1, counter: 1 })).toBe(0);
    expect(compareObservations(null, { at: 0, counter: null })).toBeLessThan(0);
    expect(compareObservations(null, null)).toBe(0);
    expect(newerObservation({ at: 1, counter: 3 }, { at: 1, counter: 4 })).toEqual({ at: 1, counter: 4 });
    expect(newerObservation(null, { at: 1, counter: null })).toEqual({ at: 1, counter: null });
  });

  test("a shelf row's position carries the observation it was recorded with", () => {
    expect(storedObservation({ progressObservedAt: 5, progressObservedCounter: 2 })).toEqual({ at: 5, counter: 2 });
    expect(storedObservation({ progressObservedAt: 5 })).toEqual({ at: 5, counter: null });
    expect(storedObservation({ progressObservedAt: null, progressObservedCounter: 2 })).toBeNull();
    expect(storedObservation({})).toBeNull();
  });
});

describe("places", () => {
  test("CFIs order exactly, whatever each device's page count says", () => {
    // The other device counts far more pages, yet its place is earlier.
    const there = progressPlace({ ...at(3), currentLocation: 900, totalLocations: 1000 });
    expect(comparePlaces(progressPlace(at(1)), there)).toBe(-1);
    expect(comparePlaces(progressPlace(at(3, 40)), progressPlace(at(3, 10)))).toBe(1);
    // A range is placed by its start.
    expect(comparePlaces({ locator: "epubcfi(/6/6!/4/2,/1:0,/1:80)", fraction: 0.3 }, progressPlace(at(3, 0)))).toBe(0);
  });

  test("without a CFI on both sides, how far into the book decides; nothing to go by orders nothing", () => {
    const page = (n: number): ReaderProgress => ({ ...at(1), cfi: null, href: null, currentLocation: n });
    expect(comparePlaces(progressPlace(page(40)), progressPlace(page(12)))).toBe(1);
    expect(comparePlaces(progressPlace(page(12)), progressPlace(page(12)))).toBe(0);
    expect(comparePlaces({ locator: null, fraction: null }, progressPlace(page(12)))).toBeNull();
  });

  test("the reader is where its position report says, and before the first one where it opened", () => {
    expect(readerPlace({ anchor: cfi(2), chapter: chapter(2), bookProgress: 0.2 }, at(1))).toEqual({
      locator: cfi(2),
      fraction: 0.2,
    });
    expect(readerPlace({ chapter: chapter(2) }, at(1))).toEqual({ locator: chapter(2), fraction: null });
    expect(readerPlace(null, at(1))).toEqual(progressPlace(at(1)));
    expect(readerPlace({}, null)).toEqual({ locator: null, fraction: null });
  });
});

describe("deciding on the stored position", () => {
  const here = progressPlace(at(1));
  const known = { at: 100, counter: 0 };

  test("a newer place elsewhere is offered, with the side of it the reader is on", () => {
    const decision = decideSyncedPosition({
      stored: { progress: at(3), observed: { at: 200, counter: null } },
      known,
      here,
    });
    expect(decision).toEqual({
      kind: "offer",
      observed: { at: 200, counter: null },
      offer: { observed: { at: 200, counter: null }, progress: at(3), side: -1 },
    });
    // A newer place behind the reader is offered too: the last observed place wins, not the furthest.
    const behind = decideSyncedPosition({
      stored: { progress: at(1), observed: { at: 200, counter: 0 } },
      known,
      here: progressPlace(at(3)),
    });
    expect(behind).toMatchObject({ kind: "offer", offer: { side: 1 } });
  });

  test("the reader's own position coming back, or anything older, changes nothing", () => {
    // Its own page turn, stored with the clock the turn was noted at.
    expect(
      decideSyncedPosition({ stored: { progress: at(2), observed: known }, known, here: progressPlace(at(3)) }),
    ).toEqual({ kind: "known" });
    expect(
      decideSyncedPosition({ stored: { progress: at(3), observed: { at: 100, counter: null } }, known, here }),
    ).toEqual({ kind: "known" });
    expect(
      decideSyncedPosition({ stored: { progress: at(3), observed: { at: 99, counter: 5 } }, known, here }),
    ).toEqual({ kind: "known" });
  });

  test("a position never observed, or none at all, is never offered", () => {
    expect(decideSyncedPosition({ stored: { progress: at(3), observed: null }, known: null, here })).toEqual({
      kind: "known",
    });
    expect(
      decideSyncedPosition({ stored: { progress: null, observed: { at: 500, counter: 0 } }, known, here }),
    ).toEqual({ kind: "known" });
  });

  test("a newer observation of where the reader already is offers nothing", () => {
    expect(
      decideSyncedPosition({ stored: { progress: at(1), observed: { at: 300, counter: 0 } }, known, here }),
    ).toEqual({ kind: "here", observed: { at: 300, counter: 0 } });
  });

  test("with nothing known yet, any observed place elsewhere is newer", () => {
    expect(
      decideSyncedPosition({ stored: { progress: at(3), observed: { at: 1, counter: null } }, known: null, here }),
    ).toMatchObject({ kind: "offer" });
  });
});

describe("reaching the offered place", () => {
  const offer = { observed: { at: 200, counter: 0 }, progress: at(3, 10), side: -1 as const };

  test("reading on short of it keeps the offer", () => {
    expect(offerReached(offer, progressPlace(at(2)))).toBe(false);
    expect(offerReached(offer, progressPlace(at(3, 5)))).toBe(false);
  });

  test("arriving at it, or turning past it, ends the offer", () => {
    expect(offerReached(offer, progressPlace(at(3, 10)))).toBe(true);
    expect(offerReached(offer, progressPlace(at(3, 60)))).toBe(true);
    expect(offerReached(offer, progressPlace(at(4)))).toBe(true);
  });

  test("an offer behind the reader ends when the reader turns back across it", () => {
    const behind = { ...offer, side: 1 as const };
    expect(offerReached(behind, progressPlace(at(4)))).toBe(false);
    expect(offerReached(behind, progressPlace(at(2)))).toBe(true);
  });

  test("a place that cannot be ordered against it ends the offer only by being it", () => {
    const unordered = { ...offer, side: null };
    expect(offerReached(unordered, progressPlace(at(4)))).toBe(false);
    expect(offerReached(unordered, { locator: cfi(3, 10), fraction: null })).toBe(true);
    expect(offerReached(offer, { locator: null, fraction: null })).toBe(false);
  });
});

describe("naming the place", () => {
  test("by its chapter in the contents", () => {
    expect(syncedPlace(at(3), toc, false)).toEqual({ kind: "chapter", title: "Chapter 3" });
  });

  test("by its page in a fixed-layout book without a chapter for it", () => {
    const page: ReaderProgress = { ...at(9), href: null, cfi: null, currentLocation: 42 };
    expect(syncedPlace(page, toc, true)).toEqual({ kind: "page", page: 42 });
  });

  test("not at all where a reflowable book's page count is this device's own", () => {
    const page: ReaderProgress = { ...at(9), href: null, currentLocation: 42 };
    expect(syncedPlace(page, toc, false)).toBeNull();
    expect(syncedPlace({ ...page, currentLocation: 0 }, [], true)).toBeNull();
  });
});
