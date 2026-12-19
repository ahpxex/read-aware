/**
 * Touch counterpart of the reader's wheel routing in scroll mode.
 *
 * A finger drag scrolls natively inside a section, but at its top or bottom
 * edge it moves nothing and emits no wheel events — so the drag's travel feeds
 * the same section-crossing and shell-dismissal accumulators the wheel does
 * (finger up = content forward = a positive wheel delta; `screenY`, so the
 * value is unaffected by any scrolling of the frame itself). While the
 * navigator's scroll-to-step option is on, the swipe is claimed instead: no
 * native scroll, and one step per touch once the drag travels far enough and
 * is clearly vertical — mostly-horizontal drags stay with the paginator's own
 * page-drag handling.
 *
 * One tracker per listener surface. The policy is read at event time, so a
 * tracker outlives settings changes. Extracted from FoliateReaderView.
 */

/**
 * Pull past a section edge that crosses into the next one. Lower than the
 * wheel's: wheel deltas are synthetic momentum units, but a finger drag maps
 * 1:1 to CSS pixels, loses the system's touch slop, and a device-pixel swipe
 * halves again through the density divisor — the wheel's distance in CSS px
 * of pull is over half a screen. This is still a deliberate pull, not a graze.
 */
export const TOUCH_SECTION_CROSS_OVERSCROLL_PX = 120;
/** Mostly-vertical travel that steps the navigator once per touch. */
export const TOUCH_STEP_THRESHOLD_PX = 48;

type TouchPointLike = { screenX: number; screenY: number };

/** The part of a TouchEvent the tracker reads. */
export type TouchNavEvent = {
  touches: ArrayLike<TouchPointLike>;
  cancelable: boolean;
  preventDefault(): void;
};

export type TouchNavPolicy = {
  /** The reading mode's swipe policy now. */
  stepping: () => { active: boolean; scrollToStep: boolean };
  /** Step the navigator by one unit. */
  step: (direction: 1 | -1) => void;
  /** Scroll-distance dismissal of the shell (shared with the wheel). */
  dismiss: (deltaY: number) => void;
  /** Section crossing past an edge (shared with the wheel), at `threshold`. */
  cross: (deltaY: number, threshold: number) => void;
};

export type TouchNavHandlers<E extends TouchNavEvent = TouchNavEvent> = {
  onTouchStart: (event: E) => void;
  onTouchMove: (event: E) => void;
  onTouchEnd: () => void;
};

/**
 * `admits`: whether a touch event belongs to the book at all. The reader root
 * also receives the touches of overlays rendered beside the viewport (the
 * image viewer, menus, the footnote popover); dragging inside one must not
 * move the book under it. Every event of a touch sequence targets the element
 * the finger landed on, so the per-event check admits or excludes whole
 * gestures. Lifting the finger is never filtered: clearing the tracker is
 * always safe, and filtering it could strand a stale one.
 */
export function createTouchNav<E extends TouchNavEvent = TouchNavEvent>(
  policy: TouchNavPolicy,
  admits: (event: E) => boolean = () => true,
): TouchNavHandlers<E> {
  let touch: { startX: number; startY: number; lastY: number; stepped: boolean } | null = null;
  return {
    onTouchStart: (event) => {
      if (!admits(event)) return;
      const point = event.touches.length === 1 ? event.touches[0] : null;
      touch = point ? { startX: point.screenX, startY: point.screenY, lastY: point.screenY, stepped: false } : null;
    },
    onTouchMove: (event) => {
      if (!admits(event)) return;
      if (!touch || event.touches.length !== 1) return;
      const point = event.touches[0];
      const deltaY = touch.lastY - point.screenY;
      touch.lastY = point.screenY;
      const stepping = policy.stepping();
      if (stepping.active && stepping.scrollToStep) {
        if (event.cancelable) event.preventDefault();
        if (touch.stepped) return;
        const travelY = touch.startY - point.screenY;
        const travelX = touch.startX - point.screenX;
        if (Math.abs(travelY) < TOUCH_STEP_THRESHOLD_PX || Math.abs(travelY) <= Math.abs(travelX)) return;
        touch.stepped = true;
        policy.step(travelY > 0 ? 1 : -1);
        return;
      }
      policy.dismiss(deltaY);
      policy.cross(deltaY, TOUCH_SECTION_CROSS_OVERSCROLL_PX);
    },
    onTouchEnd: () => {
      touch = null;
    },
  };
}
