/**
 * Which relocations observe the reader's position.
 *
 * The book's position is the LAST OBSERVED one across devices
 * (`book.sessionRecorded` in @read-aware/core): every observation recorded
 * carries a fresh clock reading and so outranks everything observed before it,
 * on any device. Only the reader's own movement may therefore count. The
 * engine also relocates when nobody moved: the layout settling after a
 * resize, a font change or a long section finishing its layout (`anchor`),
 * and the app putting the book at its saved place on opening or moving a
 * standing reader to the place another device synced. Recording those took
 * back a later page read on another device, because a book left open
 * re-stamped its old page whenever the window changed size.
 *
 * The position such a relocation reports is still shown (page numbers, the
 * progress bar), and the next real move records from it; it just does not
 * claim the reader was seen there anew.
 */

import type { ReadingModeResume } from "@read-aware/core";
import type { FoliateRelocateReason } from "./foliate-engine";
import type { ReadingLocation } from "./shell-dismissal";

export function relocateObservesPosition({
  reason,
  restoring,
  previous,
  next,
}: {
  reason: FoliateRelocateReason | undefined;
  /** The relocation carries a context the app issued to restore a saved place. */
  restoring: boolean;
  /** The position the previous relocation reported; null before the first one. */
  previous: ReadingLocation | null;
  next: ReadingLocation;
}): boolean {
  if (restoring || reason === "anchor") return false;
  // Starting over lands the first relocation of the book where the reader asked.
  if (previous == null) return true;
  return next.current !== previous.current || next.cfi !== previous.cfi;
}

/**
 * Whether two reading-mode resting places are the same unit of the same
 * content. `undefined` is a place not known at all (a position recorded before
 * the field existed), which matches nothing.
 */
export function sameReadingModeResume(
  a: ReadingModeResume | null | undefined,
  b: ReadingModeResume | null | undefined,
): boolean {
  if (a === undefined || b === undefined) return false;
  if (a === null || b === null) return a === b;
  return a.modeKey === b.modeKey && a.unitId === b.unitId && a.contentVersion === b.contentVersion && a.cfi === b.cfi;
}
