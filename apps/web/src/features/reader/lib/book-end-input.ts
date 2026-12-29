/**
 * What a finger and a wheel do on the end of the book (see `book-end`).
 *
 * It turns like the pages before it, in every reading mode. It may also be
 * taller than its window, on a phone held sideways, and then scrolls first: a
 * gesture that scrolled it is spent on that.
 */
import { createFixedLayoutSwipe, FIXED_SWIPE_MIN_PX, type FixedSwipeEvent } from "./fixed-layout-swipe";
import type { WheelGesture } from "./wheel-gesture";

type Scroller = { scrollTop: number; scrollHeight: number; clientHeight: number };

/** Whether `page` still has something to show the way `delta` goes (positive = down). */
export function scrollsOn(page: Scroller, delta: number): boolean {
  return delta > 0 ? page.scrollTop + page.clientHeight < page.scrollHeight - 1 : page.scrollTop > 1;
}

/** Which way a wheel event over the end of the book turns, or null when it turns nothing. */
export function bookEndWheel(
  event: Pick<WheelEvent, "deltaX" | "deltaY" | "ctrlKey" | "cancelable" | "preventDefault">,
  page: Scroller,
  gesture: Pick<WheelGesture, "feed" | "claim">,
  timeMs: number,
): { axis: "x" | "y"; toward: -1 | 1 } | null {
  const axis = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? "x" : "y";
  const delta = axis === "x" ? event.deltaX : event.deltaY;
  if (event.ctrlKey || delta === 0) return null;
  if (axis === "y" && scrollsOn(page, delta)) {
    gesture.claim(delta, timeMs);
    return null;
  }
  if (event.cancelable) event.preventDefault();
  const toward = gesture.feed(delta, timeMs);
  return toward === 0 ? null : { axis, toward };
}

/** A swipe across it turns towards that side; where the book scrolls, pulling it down goes back up to the text. */
export function createBookEndSwipe(policy: {
  page: () => Scroller | null;
  scrolls: () => boolean;
  turnToward: (side: -1 | 1) => void;
  back: () => void;
}) {
  const across = createFixedLayoutSwipe({
    enabled: () => true,
    panEdges: () => ({ left: true, right: true }),
    turn: (side) => policy.turnToward(side === "right" ? 1 : -1),
  });
  let pull: { x: number; y: number } | null = null;
  return {
    onTouchStart(event: FixedSwipeEvent) {
      across.onTouchStart(event);
      const touch = event.touches.length === 1 ? event.touches[0] : undefined;
      const page = policy.page();
      pull = touch && page && policy.scrolls() && !scrollsOn(page, -1) ? { x: touch.screenX, y: touch.screenY } : null;
    },
    onTouchEnd(event: FixedSwipeEvent) {
      across.onTouchEnd(event);
      const began = pull;
      pull = null;
      const touch = event.changedTouches[0];
      if (!began || !touch) return;
      const down = touch.screenY - began.y;
      if (down >= FIXED_SWIPE_MIN_PX && down > Math.abs(touch.screenX - began.x)) policy.back();
    },
  };
}
