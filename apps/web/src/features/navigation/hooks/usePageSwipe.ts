import { startTransition, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import {
  hasSelectionIn,
  isTextEntry,
  lockSwipe,
  releaseVelocity,
  scrollsHorizontally,
  shouldDismiss,
  slideTo,
  swipeOffset,
  touchOf,
  type SwipeDirection,
} from "@read-aware/ui/swipe";
import { prefersReducedMotion } from "@/features/settings";
import type { TopNav } from "@/state/ui";
import { pageBeside, swipeStands, type PageSwipe } from "../lib/page-swipe";

/** How long the pages take to the end of the way, or back, once let go. */
const SETTLE_MS = 260;

type Gesture = {
  touchId: number;
  startX: number;
  startY: number;
  target: Element;
  /** Set once the touch is a swipe with a page to bring in. */
  drag: { direction: SwipeDirection; to: TopNav; width: number; offset: number } | null;
  samples: { t: number; at: number }[];
};

/** The track at rest, its movement cleared. */
function putBack(track: HTMLElement): void {
  track.style.transition = "";
  track.style.transform = "";
  track.style.willChange = "";
}

type Options = {
  enabled: boolean;
  /** The pages side by side, in the navigation's order. */
  pages: readonly TopNav[];
  current: TopNav;
  onNavigate: (page: TopNav) => void;
};

/**
 * Turns from page to page by swiping sideways, as the navigation lays them
 * out: the page follows the finger with its neighbour beside it, and on
 * release the neighbour takes its place or both go back.
 *
 * `track` is what holds the pages and moves; the caller stands `swipe.to`
 * beside `swipe.from` on it. The movement itself is an inline transform, so a
 * page that takes a moment to render holds up nothing.
 *
 * A touch is left to whatever in the page wants it: text entry, a selection,
 * something that scrolls sideways, a menu open over the page, or a gesture of
 * its own (a note's Delete), which claims the move by preventing its default.
 */
export function usePageSwipe(track: RefObject<HTMLElement | null>, { enabled, pages, current, onNavigate }: Options) {
  const [held, setHeld] = useState<PageSwipe<TopNav> | null>(null);
  // The page a swipe brought in has arrived already: it plays no entrance of its own.
  const [slidIn, setSlidIn] = useState<TopNav | null>(null);
  const swipe = held && enabled && swipeStands(held, current) ? held : null;
  if (held && !swipe) setHeld(null);
  if (slidIn !== null && !swipe && slidIn !== current) setSlidIn(null);

  const gesture = useRef<Gesture | null>(null);
  const stopSettling = useRef<(() => void) | null>(null);

  // Back on its place in the commit that leaves one page on it, before a frame shows the two apart.
  useLayoutEffect(() => {
    if (swipe) return;
    stopSettling.current?.();
    stopSettling.current = null;
    if (gesture.current?.drag) gesture.current = null;
    const el = track.current;
    if (el) putBack(el);
  }, [swipe, track]);

  const beside = useEffectEvent((direction: SwipeDirection) => pageBeside(pages, current, direction));
  const begin = useEffectEvent((to: TopNav, side: SwipeDirection) => {
    startTransition(() => {
      setHeld({ from: current, to, side, committed: false });
      setSlidIn(to);
    });
  });
  const commit = useEffectEvent((to: TopNav, side: SwipeDirection) => {
    setHeld({ from: current, to, side, committed: true });
    setSlidIn(to);
    onNavigate(to);
  });

  useEffect(() => {
    const el = track.current;
    if (!el || !enabled) return;

    const settle = (to: number) => {
      stopSettling.current?.();
      let there = false;
      const stop = slideTo(el, to, prefersReducedMotion() ? 0 : SETTLE_MS, () => {
        there = true;
        stopSettling.current = null;
        flushSync(() => setHeld(null));
        // A swipe given up before its page was even rendered leaves nothing to commit.
        putBack(el);
      });
      if (!there) stopSettling.current = stop;
    };
    const giveUp = () => {
      const dragging = gesture.current?.drag;
      gesture.current = null;
      if (dragging) settle(0);
    };

    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return giveUp();
      const target = event.target instanceof Element ? event.target : null;
      gesture.current = null;
      if (!target || target.closest('[role="dialog"]') || isTextEntry(target) || hasSelectionIn(el)) return;
      const touch = event.touches[0]!;
      gesture.current = {
        touchId: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        target,
        drag: null,
        samples: [],
      };
    };

    const onMove = (event: TouchEvent) => {
      const now = gesture.current;
      if (!now) return;
      const touch = touchOf(event, now.touchId);
      if (!touch) return;
      const dx = touch.clientX - now.startX;
      if (!now.drag) {
        // Taken by something inside the page, or by the browser's own scrolling.
        if (event.defaultPrevented || !event.cancelable) {
          gesture.current = null;
          return;
        }
        const lock = lockSwipe(dx, touch.clientY - now.startY, dx < 0 ? "left" : "right", false);
        if (lock.kind === "pending") return;
        // A second swipe while the pages still slide goes on from where they are going.
        if (lock.kind === "drag" && stopSettling.current) flushSync(() => setHeld(null));
        const to = lock.kind === "drag" ? beside(lock.direction) : undefined;
        if (lock.kind !== "drag" || to === undefined || scrollsHorizontally(now.target, el, dx)) {
          gesture.current = null;
          return;
        }
        now.drag = { direction: lock.direction, to, width: el.getBoundingClientRect().width, offset: 0 };
        el.style.transition = "none";
        el.style.willChange = "transform";
        begin(to, lock.direction === 1 ? -1 : 1);
      }
      event.preventDefault();
      const { direction, width } = now.drag;
      now.drag.offset = Math.max(-width, Math.min(width, swipeOffset(dx, direction)));
      now.samples.push({ t: event.timeStamp, at: touch.clientX });
      el.style.transform = `translateX(${now.drag.offset}px)`;
    };

    const onEnd = (event: TouchEvent) => {
      const now = gesture.current;
      if (!now || !touchOf(event, now.touchId)) return;
      gesture.current = null;
      if (!now.drag) return;
      // Not a tap on what the finger started from.
      if (event.cancelable) event.preventDefault();
      const { direction, to, width, offset } = now.drag;
      const turns = event.type === "touchend" && shouldDismiss(offset, releaseVelocity(now.samples), width, direction);
      if (turns) flushSync(() => commit(to, direction === 1 ? -1 : 1));
      settle(turns ? direction * width : 0);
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
      stopSettling.current?.();
      stopSettling.current = null;
      gesture.current = null;
      putBack(el);
    };
  }, [enabled, track]);

  return { swipe, slidIn };
}
