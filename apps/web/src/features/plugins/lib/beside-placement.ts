import type { ViewportBounds } from "@read-aware/ui";
import type { PluginResultAnchor } from "../components/plugin-view-types";

const WIDTH = 384;
const MAX_HEIGHT = 352;
/** Below the words unless less than this is left there and there is more above them. */
const ENOUGH_HEIGHT = 260;
const GAP = 8;
const EDGE = 12;

export type BesidePlacement = {
  left: number;
  width: number;
  maxHeight: number;
  /** The edge next to the words, which stays put while the content grows away from it. */
  edge: { top: number } | { bottom: number };
};

/**
 * Where a card about some words goes: under them, or over them near the bottom
 * of the window, and inside `view` either way. The side is chosen by the room
 * there is and not by the content, which is still being written when it opens.
 * `bottom` counts from the bottom of the window, as CSS does.
 */
export function besidePlacement(
  anchor: PluginResultAnchor["rect"],
  view: ViewportBounds,
  windowHeight: number,
): BesidePlacement {
  const width = Math.min(WIDTH, view.right - view.left - 2 * EDGE);
  const centered = anchor.left + anchor.width / 2 - width / 2;
  const left = Math.max(view.left + EDGE, Math.min(centered, view.right - EDGE - width));
  const below = view.bottom - EDGE - (anchor.top + anchor.height + GAP);
  const above = anchor.top - GAP - (view.top + EDGE);
  const under = below >= ENOUGH_HEIGHT || below >= above;
  return {
    left,
    width,
    maxHeight: Math.min(MAX_HEIGHT, Math.max(0, under ? below : above)),
    edge: under ? { top: anchor.top + anchor.height + GAP } : { bottom: windowHeight - anchor.top + GAP },
  };
}
