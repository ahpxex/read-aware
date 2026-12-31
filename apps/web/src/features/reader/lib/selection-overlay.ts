import type { ReadingSelectionSnapshot } from "@read-aware/core";
import type { SelectionOverlayRect } from "@/features/selection";

export type ReaderSelectionAppearance = "selection" | "highlight" | "underline" | "note";

export type ReaderSelectionState = {
  anchorRect: SelectionOverlayRect | null;
  appearance: ReaderSelectionAppearance;
  cfiRange: string | null;
  chapterHref: string | null;
  rects: SelectionOverlayRect[];
  text: string;
  /** The passage the selection sits in (windowed), for a context-aware lookup. */
  context?: string;
  /** The language tag the book declares there. */
  language?: string;
  captured?: ReadingSelectionSnapshot;
};

/**
 * What a menu over a passage keeps clear of: all its lines, or those in the
 * column it ends in where it began in the one before. The lines come in reading
 * order, so one that lies wholly below the next is the end of another column.
 */
export function passageAnchor(rects: readonly SelectionOverlayRect[]): SelectionOverlayRect | null {
  let anchor = rects.at(-1) ?? null;
  for (let index = rects.length - 2; anchor && index >= 0; index--) {
    const line = rects[index]!;
    if (line.top >= rects[index + 1]!.top + rects[index + 1]!.height) break;
    const left = Math.min(anchor.left, line.left);
    const top = Math.min(anchor.top, line.top);
    anchor = {
      left,
      top,
      width: Math.max(anchor.left + anchor.width, line.left + line.width) - left,
      height: Math.max(anchor.top + anchor.height, line.top + line.height) - top,
    };
  }
  return anchor;
}
