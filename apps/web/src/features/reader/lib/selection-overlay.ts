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
  captured?: ReadingSelectionSnapshot;
};
