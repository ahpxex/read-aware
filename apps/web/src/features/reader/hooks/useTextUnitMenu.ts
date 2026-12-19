import { useCallback, useEffect, useState } from "react";
import type { SelectionOverlayRect } from "../lib/selection-overlay";

/**
 * The text-unit mode's sentence menu on pointer devices: a tap on the resting
 * unit's wash opens it where the tap landed, with the selection menu's
 * actions aimed at that unit.
 *
 * It and the selection menu never share a frame: a live selection hides it
 * at render, and closes it once the selection menu has taken over. It also
 * closes when the mode turns off, and on a relocate only when the page really
 * moved — a tap is often followed by a relocate that is the viewport settling,
 * which must not kill the menu it just opened. Extracted from
 * FoliateReaderView.
 */
export function useTextUnitMenu({ modeActive, selectionLive }: { modeActive: boolean; selectionLive: boolean }) {
  const [anchor, setAnchor] = useState<SelectionOverlayRect | null>(null);

  useEffect(() => {
    if (selectionLive) setAnchor(null);
  }, [selectionLive]);
  useEffect(() => {
    if (!modeActive) setAnchor(null);
  }, [modeActive]);

  /** Open the menu at `at`, or close it if it is open. */
  const toggle = useCallback((at: SelectionOverlayRect | null) => {
    setAnchor((open) => (open ? null : at));
  }, []);
  const close = useCallback(() => setAnchor(null), []);
  /** The reader relocated from page `previous` (null before the first) to `next`. */
  const relocated = useCallback((previous: { current: number } | null, next: { current: number }) => {
    if (previous && previous.current !== next.current) setAnchor(null);
  }, []);

  const shown = modeActive && !selectionLive;
  return { shown, anchor: shown ? anchor : null, toggle, close, relocated };
}
