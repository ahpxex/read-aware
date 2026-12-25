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

/**
 * Whether the note card stays open through a relocation that lets go of the
 * passage. The desktop card sits on the page, so moving the page closes it
 * (saving). A phone's sheet covers the page and closes only by its own ways out.
 * On a tablet the card is beside the passage as on a desktop, but opening it
 * brings up the on-screen keyboard, which shortens the page and lays the book
 * out again: closing on that left a reader no way to write a note at all. A
 * re-layout at the same width is that keyboard coming or going; one at another
 * width is the device turned, where the card's place on the page is lost.
 */
export function relocateKeepsNoteCard({
  phone,
  screenKeyboard,
  reason,
  openedAtWidth,
  width,
}: {
  /** The card is the phone layout's sheet. */
  phone: boolean;
  /** The device types on its own screen. */
  screenKeyboard: boolean;
  reason: FoliateRelocateReason | undefined;
  /** The page's width when the card opened. */
  openedAtWidth: number;
  width: number;
}): boolean {
  if (phone) return true;
  return screenKeyboard && reason === "anchor" && width === openedAtWidth;
}
