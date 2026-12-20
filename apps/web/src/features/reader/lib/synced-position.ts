/**
 * A newer place synced from another device while the book is open here.
 *
 * The book's position is the LAST OBSERVED one across devices
 * (`book.sessionRecorded` in @read-aware/core): each observation carries a
 * hybrid logical clock reading, and the projection keeps the newest. An open
 * reader never jumps by itself (see position-observation.ts), so when the
 * stored position turns newer than anything this reader has accounted for —
 * the place it opened at, its own page turns, places it was offered before —
 * and it is somewhere else, the reader offers to go there. Its own turns
 * coming back through the store are never newer than the turn itself, so
 * they are never offered.
 *
 * The offer stands while the reader reads on short of that place, and goes
 * once the reader reaches or crosses it.
 */

import {
  compareCfiStarts,
  readingProgressFraction,
  type LibraryBookRow,
  type ReaderProgress,
} from "@/features/library";
import { tocLabelForHref } from "./epub-utils";
import type { ReadingCursor, TocEntry } from "./reader-types";

/** When a position was observed: a hybrid logical clock reading (`observedAt`, `observedCounter`). */
export type ObservationClock = {
  at: number;
  /** Null for an observation recorded without one, which orders below any counted reading of the same `at`. */
  counter: number | null;
};

/** The order of two observations, as the projection keeps the last one
 * (`apply_position` in storage/apply.rs). An unknown one is older than any. */
export function compareObservations(a: ObservationClock | null, b: ObservationClock | null): number {
  if (!a || !b) return Number(!!a) - Number(!!b);
  return a.at - b.at || (a.counter ?? -1) - (b.counter ?? -1);
}

/** The newer of two observations. */
export function newerObservation(a: ObservationClock | null, b: ObservationClock | null): ObservationClock | null {
  return compareObservations(a, b) >= 0 ? a : b;
}

/** The observation a shelf row's position carries; null for one never observed. */
export function storedObservation(
  row: Pick<LibraryBookRow, "progressObservedAt" | "progressObservedCounter">,
): ObservationClock | null {
  return row.progressObservedAt == null
    ? null
    : { at: row.progressObservedAt, counter: row.progressObservedCounter ?? null };
}

/** A place in the book, as far as two devices can compare it. */
export type BookPlace = {
  /** The CFI, or the chapter where there is none. */
  locator: string | null;
  /** How far into the book, 0..1. */
  fraction: number | null;
};

export function progressPlace(progress: ReaderProgress): BookPlace {
  return { locator: progress.cfi ?? progress.href ?? null, fraction: readingProgressFraction(progress) };
}

/** Where the reader is: its live position report, or before the first one, the place it opened at. */
export function readerPlace(cursor: ReadingCursor | null, opened: ReaderProgress | null): BookPlace {
  if (cursor && (cursor.anchor || cursor.chapter || cursor.bookProgress != null))
    return { locator: cursor.anchor ?? cursor.chapter ?? null, fraction: cursor.bookProgress ?? null };
  return opened ? progressPlace(opened) : { locator: null, fraction: null };
}

/**
 * Whether `a` comes before (-1), at (0) or after (1) `b`; null when the two
 * cannot be ordered. A CFI is exact whatever each device's layout; without
 * one on both sides, how far into the book each is decides.
 */
export function comparePlaces(a: BookPlace, b: BookPlace): -1 | 0 | 1 | null {
  if (a.locator && a.locator === b.locator) return 0;
  const exact = a.locator && b.locator ? compareCfiStarts(a.locator, b.locator) : null;
  if (exact !== null) return Math.sign(exact) as -1 | 0 | 1;
  if (a.fraction != null && b.fraction != null) return Math.sign(a.fraction - b.fraction) as -1 | 0 | 1;
  return null;
}

export type SyncedPositionOffer = {
  /** The observation offered; a newer one replaces the offer. */
  observed: ObservationClock;
  /** The place to go to, as recorded. */
  progress: ReaderProgress;
  /** Where the reader was against that place when it was offered: before
   *  (-1) or after (1) it, or null when the two could not be ordered. */
  side: -1 | 1 | null;
};

export type SyncedPositionDecision =
  /** Not newer than what this reader has accounted for: nothing changes. */
  | { kind: "known" }
  /** Newer, and where the reader already is: nothing to offer, and an older offer is moot. */
  | { kind: "here"; observed: ObservationClock }
  /** Newer, somewhere else: offered, replacing any older offer. */
  | { kind: "offer"; observed: ObservationClock; offer: SyncedPositionOffer };

/**
 * What the reader does about the book's stored position. `known` is the
 * newest observation this reader has accounted for: the one it opened at,
 * its own latest page turn, and every stored one it has decided on before.
 */
export function decideSyncedPosition({
  stored,
  known,
  here,
}: {
  stored: { progress: ReaderProgress | null; observed: ObservationClock | null };
  known: ObservationClock | null;
  here: BookPlace;
}): SyncedPositionDecision {
  const { progress, observed } = stored;
  if (!progress || !observed || compareObservations(observed, known) <= 0) return { kind: "known" };
  const order = comparePlaces(here, progressPlace(progress));
  if (order === 0) return { kind: "here", observed };
  return { kind: "offer", observed, offer: { observed, progress, side: order } };
}

/** The reader has reached the offered place, or read across it. */
export function offerReached(offer: SyncedPositionOffer, here: BookPlace): boolean {
  const order = comparePlaces(here, progressPlace(offer.progress));
  if (order === null) return false;
  return order === 0 || (offer.side !== null && order !== offer.side);
}

/** How the offer names the place: its chapter, or a fixed-layout book's page. */
export type SyncedPlace = { kind: "chapter"; title: string } | { kind: "page"; page: number };

export function syncedPlace(
  progress: ReaderProgress,
  toc: readonly TocEntry[],
  fixedLayout: boolean,
): SyncedPlace | null {
  const title = tocLabelForHref(toc, progress.href)?.trim();
  if (title) return { kind: "chapter", title };
  // A fixed layout's pages are the book's own, the same on every device.
  if (fixedLayout && progress.currentLocation > 0) return { kind: "page", page: progress.currentLocation };
  return null;
}
