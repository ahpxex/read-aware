import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import {
  EDGE_BACK_ZONE_PX,
  hasSelectionIn,
  isTextEntry,
  lockSwipe,
  releaseVelocity,
  scrollsHorizontally,
  shouldDismiss,
  slideTo,
  swipeOffset,
  touchOf,
  type SwipeAxis,
  type SwipeExit,
  type SwipeLock,
} from "@read-aware/ui/swipe";
import { prefersReducedMotion } from "@/features/settings";

/** How long the sheet takes to leave, or to settle back, after release. */
const SETTLE_MS = 200;

type Options = {
  /** The sheet is open. */
  open: boolean;
  /** Gestures apply (a phone sheet that is currently shown). */
  enabled: boolean;
  /** The side the sheet slides out to when it closes. One that rose from the
   *  bottom leaves downward, and by the back swipe from the left edge too. */
  exit: SwipeExit;
  /** The part a drag has to start on (a page's top bar, above a transcript that
   *  scrolls by the same movement); without it, anywhere on the sheet. The back
   *  swipe starts anywhere along the edge. */
  handleRef?: RefObject<HTMLElement | null>;
  /** Navigation pages accept only a rightward swipe from the left edge. */
  edgeOnly?: boolean;
  /** Changes when a back swipe reveals another page without closing the sheet. */
  navigationKey?: string | number | null;
  onDismiss: () => void;
};

type Gesture = {
  touchId: number;
  startX: number;
  startY: number;
  atEdge: boolean;
  /** Started where a drag may. */
  onHandle: boolean;
  target: Element | null;
  /** A drag here would fight text entry or an active selection. */
  guarded: boolean;
  lock: SwipeLock;
  axis: SwipeAxis;
  /** The sheet's size along the axis. */
  extent: number;
  offset: number;
  samples: { t: number; at: number }[];
};

function clearInlineMotion(el: HTMLElement): void {
  el.style.transform = "";
  el.style.opacity = "";
  el.style.transition = "";
  el.style.willChange = "";
}

/**
 * Swipe-to-dismiss for a phone sheet (see `@read-aware/ui/swipe` for
 * the gesture rules). While a gesture holds the sheet, it moves by inline
 * transform. The sheet's own open/closed classes keep owning its resting
 * state, and the inline motion is cleared once that state has taken over.
 *
 * A back swipe can carry a sheet out to the right although its closed
 * position is on the left, or below. It then leaves invisibly: the inline position is
 * held, faded out, until React commits the closed state, and only then is the
 * inline motion cleared without a transition (see the layout effect below).
 * Settings reuses this motion in edge-only mode: navigationKey clears the held
 * position when a deeper page returns to the list while the sheet stays open.
 */
export function usePanelSwipeDismiss<T extends HTMLElement>(
  ref: RefObject<T | null>,
  { open, enabled, exit, handleRef, edgeOnly = false, navigationKey, onDismiss }: Options,
): void {
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const awaitingClose = useRef(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !awaitingClose.current) return;
    awaitingClose.current = false;
    // The closed classes or the previous page are applied; drop the held
    // position without animating back across the screen.
    el.style.transition = "none";
    el.style.transform = "";
    el.style.opacity = "";
    el.getBoundingClientRect(); // lays out now, so the reset is not animated
    el.style.transition = "";
    el.style.willChange = "";
  }, [open, navigationKey, ref]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled || !open) return;
    let gesture: Gesture | null = null;
    let settling = false;
    let cancelSettle = () => {};

    const settle = (to: number, axis: SwipeAxis, done: () => void) => {
      cancelSettle();
      settling = true;
      const stop = slideTo(
        el,
        to,
        prefersReducedMotion() ? 0 : SETTLE_MS,
        () => {
          settling = false;
          done();
        },
        axis,
      );
      cancelSettle = () => {
        stop();
        settling = false;
      };
    };

    const onStart = (event: TouchEvent) => {
      // Native listeners do not receive events from portaled dialogs/menus.
      // Inline nested dialogs must likewise own their own gestures.
      const target = event.target instanceof Element ? event.target : null;
      if (target && (!el.contains(target) || target.closest('[role="dialog"]') !== el.closest('[role="dialog"]')))
        return;
      if (settling || event.touches.length !== 1) {
        if (gesture?.lock.kind === "edge-back" || gesture?.lock.kind === "drag")
          settle(0, gesture.axis, () => clearInlineMotion(el));
        gesture = null;
        return;
      }
      const touch = event.touches[0];
      const atEdge = touch.clientX <= EDGE_BACK_ZONE_PX;
      if (edgeOnly && (!atEdge || isTextEntry(target) || hasSelectionIn(el))) return;
      const onHandle = !handleRef || (target !== null && handleRef.current?.contains(target) === true);
      if (!onHandle && !atEdge) return;
      gesture = {
        touchId: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        atEdge,
        onHandle,
        target,
        guarded: isTextEntry(target) || hasSelectionIn(el),
        lock: { kind: "pending" },
        axis: "X",
        extent: 0,
        offset: 0,
        samples: [],
      };
    };

    const onMove = (event: TouchEvent) => {
      const current = gesture;
      if (!current) return;
      if (event.touches.length !== 1) {
        gesture = null;
        if (current.lock.kind === "edge-back" || current.lock.kind === "drag")
          settle(0, current.axis, () => clearInlineMotion(el));
        return;
      }
      const touch = touchOf(event, current.touchId);
      if (!touch) return;
      const dx = touch.clientX - current.startX;
      const dy = touch.clientY - current.startY;
      if (current.lock.kind === "pending") {
        // A sideways movement from the edge is the back swipe whichever way the sheet leaves.
        const sideways = exit !== "down" || (current.atEdge && Math.abs(dx) > Math.abs(dy));
        const lock = lockSwipe(dx, dy, sideways && exit === "down" ? "right" : exit, current.atEdge);
        if (lock.kind === "pending") return;
        // The edge back swipe wins over the sheet's content, as it does in
        // iOS; an ordinary drag yields to text entry, selections and
        // anything that scrolls sideways under the finger.
        if (
          lock.kind === "release" ||
          (edgeOnly && lock.kind !== "edge-back") ||
          (lock.kind === "drag" &&
            (!current.onHandle || current.guarded || (sideways && scrollsHorizontally(current.target, el, dx))))
        ) {
          gesture = null;
          return;
        }
        current.lock = lock;
        current.axis = sideways ? "X" : "Y";
        const box = el.getBoundingClientRect();
        current.extent = sideways ? box.width : box.height;
        el.style.transition = "none";
        el.style.willChange = "transform";
      }
      if (current.lock.kind !== "edge-back" && current.lock.kind !== "drag") return;
      event.preventDefault();
      const along = current.axis === "X";
      current.offset = swipeOffset(along ? dx : dy, current.lock.direction);
      current.samples.push({ t: event.timeStamp, at: along ? touch.clientX : touch.clientY });
      el.style.transform = `translate${current.axis}(${current.offset}px)`;
    };

    const onEnd = (event: TouchEvent) => {
      const current = gesture;
      if (!current || !touchOf(event, current.touchId)) return;
      gesture = null;
      if (current.lock.kind !== "edge-back" && current.lock.kind !== "drag") return;
      if (event.cancelable) event.preventDefault();
      const { direction } = current.lock;
      const leave =
        event.type === "touchend" &&
        shouldDismiss(current.offset, releaseVelocity(current.samples), current.extent, direction);
      if (!leave) {
        settle(0, current.axis, () => clearInlineMotion(el));
        return;
      }
      settle(direction * current.extent, current.axis, () => {
        // Hold the off-screen position, invisible, until the closed state
        // commits (the layout effect above clears it).
        el.style.transition = "none";
        el.style.opacity = "0";
        awaitingClose.current = true;
        dismissRef.current();
      });
    };

    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
      cancelSettle();
      // Disabled mid-gesture (the chrome hid): let the classes take over.
      if (!awaitingClose.current) clearInlineMotion(el);
    };
  }, [open, enabled, exit, handleRef, edgeOnly, navigationKey, ref]);
}
