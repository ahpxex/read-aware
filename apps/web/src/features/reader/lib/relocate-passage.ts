/**
 * When a relocation lets go of the passage the reader is working with: the
 * text selection and its menu, an open mark menu and the note card.
 *
 * Moving lets go of it: a page turn, a scroll, a jump. So does a re-layout that
 * changed the reader's place, since the passage then sits elsewhere. What keeps
 * it is the engine settling a section's layout around a reader who has not
 * moved: once the main thread is idle, often a moment after a page turn, it
 * reports the same place again as a re-layout (`anchor`). Dropping the
 * passage there closed a selection's menu under a reader who had just made it.
 */

import type { FoliateRelocateReason } from "./foliate-engine";
import type { ReadingLocation } from "./shell-dismissal";

export function relocateKeepsPassage({
  reason,
  previous,
  next,
}: {
  reason: FoliateRelocateReason | undefined;
  /** The position the previous relocation reported; null before the first one. */
  previous: ReadingLocation | null;
  next: ReadingLocation;
}): boolean {
  if (previous == null || reason !== "anchor") return false;
  return next.current === previous.current && next.cfi === previous.cfi;
}
