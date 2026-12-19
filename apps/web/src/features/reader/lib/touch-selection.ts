import type { DomainActor } from "../../../platform/domain-actor";
import { readingSelectionFeedback } from "./reading-document-input";
import { getNormalizedSelectionText } from "./selection-overlay";

/**
 * Touch-made selections in a section document.
 *
 * Long-pressing hands the gesture to the system's selection handles and the
 * reader's pointer stream ends in `pointercancel`, so the pointerup capture
 * never sees a touch-made selection. On coarse pointers, watch
 * `selectionchange` instead and surface the selection menu once the handles
 * rest; dragging a handle keeps deferring it, releasing re-anchors the menu.
 * A system selection dismissed meanwhile (a tap elsewhere, Cut/Copy) clears
 * the reader's, so its menu does not float over nothing. A change the reader
 * made itself and already handled settles nothing.
 *
 * Extracted from FoliateReaderView; the timers are injectable for tests.
 */

/** How long the handles rest (no further changes) before the menu appears. */
export const TOUCH_SELECTION_SETTLE_MS = 350;

export type TouchSelectionHandlers = {
  /** The document is still one the reader shows. */
  shown: () => boolean;
  /** The reader holds a selection. */
  held: () => boolean;
  /** Take the document's selection as the reader's, opening its menu. */
  capture: (origin: DomainActor) => void;
  /** Drop the reader's selection. */
  clear: (origin: DomainActor) => void;
};

type Timers = {
  setTimeout: (callback: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
};

const windowTimers: Timers = {
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (id) => window.clearTimeout(id),
};

function hasTextSelection(doc: Document): boolean {
  const selection = doc.getSelection?.();
  return (
    !!selection &&
    selection.rangeCount > 0 &&
    !selection.getRangeAt(0).collapsed &&
    getNormalizedSelectionText(selection).length > 0
  );
}

export function watchTouchSelection(doc: Document, handlers: TouchSelectionHandlers, timers: Timers = windowTimers) {
  let settleTimer: number | null = null;
  doc.addEventListener("selectionchange", (event) => {
    if (settleTimer != null) timers.clearTimeout(settleTimer);
    const feedback = readingSelectionFeedback(doc, event);
    if (feedback.handled) {
      settleTimer = null;
      return;
    }
    settleTimer = timers.setTimeout(() => {
      settleTimer = null;
      if (!feedback.current() || !handlers.shown()) return;
      if (hasTextSelection(doc)) handlers.capture(feedback.origin);
      else if (handlers.held()) handlers.clear(feedback.origin);
    }, TOUCH_SELECTION_SETTLE_MS);
  });
}
