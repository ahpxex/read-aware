/**
 * Acting on selected words, shared by every surface that offers it: the reader
 * over a book's passages, and the AI chat over its replies. The surface owns
 * what is selected and what its actions do; this feature owns the menus, where
 * they sit, smart selection, and the operating system's text services.
 */

export { SelectionMenu, type SelectionMenuAsk, type SelectionMenuProps } from "./components/SelectionMenu";
export { MarkMenu, type MarkMenuProps } from "./components/MarkMenu";
// Any floating surface over a passage (a note card, a footnote, a hold menu) is placed alike.
export { useAnchoredMenuPosition } from "./hooks/useAnchoredMenuPosition";

// Smart selection: a drag moves onto the word, clause and sentence edges it nearly reaches.
export { snapSelectionRange } from "./lib/selection-snap-range";
export {
  getNormalizedSelectionText,
  getSelectionContext,
  getSelectionOverlayRects,
  type SelectionOverlayRect,
} from "./lib/selection-text";

// The system dictionary, sharing and text apps, for any passage.
export { useSystemTextMenuItems, type SystemTextMenuItem } from "./hooks/useSystemTextMenuItems";
export { useSystemTextFailure } from "./hooks/useSystemTextFailure";
export {
  bindSystemTextHandlers,
  type SystemTextHandlers,
  type SystemTextPassage,
} from "./lib/system-text-handlers";
export {
  documentRangePlacement,
  rangeFont,
  rootRectToViewport,
  type LookUpPlacement,
} from "./lib/text-placement";
