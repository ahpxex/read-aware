import { useEffect, useRef } from "react";

/**
 * Escape dismisses one overlay at a time: the one opened last.
 *
 * Overlays nest — a Select's listbox inside a Popover, a menu or a second
 * dialog over a dialog — and each closes on Escape. Listening for Escape
 * separately, every open overlay closed on the same key press: the earliest
 * listener ran first, so Escape in a menu inside Settings closed Settings
 * too, and a dialog opened over another could not stop its parent from
 * closing. So the overlays share one listener and one stack. A key press
 * closes the top layer only and is marked handled (`preventDefault`).
 *
 * The listener is on the document, in the bubble phase. A handler on the
 * focused control itself (a menu's own keys, a field that clears on Escape)
 * runs first, and when it marks the event handled no layer closes. A page's
 * window listener runs after, and it should skip a handled Escape the same way.
 */

type Layer = { dismiss: () => void };

const layers: Layer[] = [];

function handleKeyDown(event: KeyboardEvent) {
  // An IME composition's Escape cancels the composition, nothing else.
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
  const top = layers[layers.length - 1];
  if (!top) return;
  event.preventDefault();
  top.dismiss();
}

/** Puts a layer on top of the stack; the returned function removes it. */
export function pushEscapeLayer(dismiss: () => void): () => void {
  const layer: Layer = { dismiss };
  if (layers.length === 0) document.addEventListener("keydown", handleKeyDown);
  layers.push(layer);
  return () => {
    const index = layers.indexOf(layer);
    if (index !== -1) layers.splice(index, 1);
    if (layers.length === 0) document.removeEventListener("keydown", handleKeyDown);
  };
}

/**
 * While `open`, Escape calls `onEscape` unless something opened later is
 * still open, in which case it closes that instead.
 */
export function useEscapeLayer(open: boolean, onEscape: () => void): void {
  const onEscapeRef = useRef(onEscape);
  useEffect(() => {
    onEscapeRef.current = onEscape;
  });
  useEffect(() => {
    if (!open) return;
    return pushEscapeLayer(() => onEscapeRef.current());
  }, [open]);
}
