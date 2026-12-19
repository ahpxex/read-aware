/**
 * Swipe page turns for fixed-layout books (PDF, CBZ) in paginated modes.
 *
 * Foliate's reflowable paginator ships its own touch handling (page-swipe.ts
 * in the engine); the fixed-layout renderer has none, so without this a
 * paginated PDF cannot be turned at all on a touch device. Short and
 * decisively horizontal keeps long-press selection and vertical scrolling
 * untouched. A page zoomed past the viewport is dragged around instead,
 * turning only for a swipe that started at its edge on that side.
 *
 * The policy is read at gesture time, not attach time: layout detection can
 * land after the first section loads, and the reading mode may change over a
 * document's lifetime. Extracted from FoliateReaderView.
 */

/** Horizontal travel a swipe needs. */
export const FIXED_SWIPE_MIN_PX = 60;
/** A press longer than this is a hold or a slow drag, not a swipe. */
export const FIXED_SWIPE_MAX_MS = 600;
/** Horizontal travel must exceed vertical by this factor. */
const FIXED_SWIPE_AXIS_RATIO = 1.5;

type TouchPointLike = { screenX: number; screenY: number };

/** The part of a TouchEvent the recognizer reads. */
export type FixedSwipeEvent = {
  touches: ArrayLike<TouchPointLike>;
  changedTouches: ArrayLike<TouchPointLike>;
};

export type FixedSwipePolicy = {
  /** Swipes turn pages now: a fixed-layout book in a paginated mode. */
  enabled: () => boolean;
  /** The page's pan edges at touch start: whether it can pan no further left/right. */
  panEdges: () => { left: boolean; right: boolean };
  /** Reveal the page on that side, in visual direction (RTL-correct). */
  turn: (side: "left" | "right") => void;
  now?: () => number;
};

export function createFixedLayoutSwipe(policy: FixedSwipePolicy) {
  const now = policy.now ?? (() => Date.now());
  let start: { x: number; y: number; at: number; edges: { left: boolean; right: boolean } } | null = null;
  return {
    onTouchStart(event: FixedSwipeEvent) {
      const touch = event.touches[0];
      start =
        event.touches.length === 1 && touch
          ? { x: touch.screenX, y: touch.screenY, at: now(), edges: policy.panEdges() }
          : null;
    },
    onTouchEnd(event: FixedSwipeEvent) {
      const began = start;
      start = null;
      if (!began || !policy.enabled()) return;
      const touch = event.changedTouches[0];
      if (!touch) return;
      const dx = touch.screenX - began.x;
      const dy = touch.screenY - began.y;
      if (now() - began.at > FIXED_SWIPE_MAX_MS) return;
      if (Math.abs(dx) < FIXED_SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * FIXED_SWIPE_AXIS_RATIO) return;
      if (!(dx < 0 ? began.edges.right : began.edges.left)) return;
      // Swiping the content leftwards reveals the page on the right, and vice
      // versa — correct under RTL too.
      policy.turn(dx < 0 ? "right" : "left");
    },
  };
}
