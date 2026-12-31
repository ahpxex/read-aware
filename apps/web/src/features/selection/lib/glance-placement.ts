import type { ViewportBounds } from "@read-aware/ui";
import { besidePlacement, type BesidePlacement } from "@/features/plugins";
import type { SelectionOverlayRect } from "./selection-text";

/** Less room than this shows too little to be worth reading. */
const LEAST_HEIGHT = 120;
const EDGE = 12;

/**
 * Where the card about the selected words goes: beside the words and their bar
 * taken together, so it covers neither and the bar stays where it is while the
 * card grows. Words that fill the page leave no room; then it lies over their
 * far end from the bar. All in the coordinates of an overlay `height` high.
 */
export function glancePlacement(
  words: SelectionOverlayRect,
  bar: { top: number; height: number },
  bounds: ViewportBounds,
  height: number,
): BesidePlacement {
  const top = Math.min(words.top, bar.top);
  const bottom = Math.max(words.top + words.height, bar.top + bar.height);
  const beside = besidePlacement({ left: words.left, width: words.width, top, height: bottom - top }, bounds, height);
  if (beside.maxHeight >= LEAST_HEIGHT) return beside;
  const barIsLow = bar.top + bar.height / 2 > (bounds.top + bounds.bottom) / 2;
  const free = barIsLow ? bar.top - bounds.top : bounds.bottom - bar.top - bar.height;
  return {
    ...beside,
    maxHeight: Math.max(LEAST_HEIGHT, Math.min(free - 2 * EDGE, (bounds.bottom - bounds.top) / 3)),
    edge: barIsLow ? { top: bounds.top + EDGE } : { bottom: height - bounds.bottom + EDGE },
  };
}
