import { useLayoutEffect, useRef, type RefObject } from "react";
import { prefersReducedMotion } from "@/features/settings";

/** The pace of the top bar, which the dock's top moves with. */
const BAR_MOTION: KeyframeAnimationOptions = { duration: 250, easing: "ease-out" };

const slideFrom = (element: Element | null | undefined, offset: number) =>
  element?.animate([{ transform: `translateY(${offset}px)` }, { transform: "none" }], BAR_MOTION);

/**
 * Keeps a dock's top against whatever is above it: the top bar while it shows,
 * the window's edge once the bar is gone, so no empty strip is left in the
 * bar's place. The room comes off, or goes back, at the top of the dock's
 * scrolling list; the list is scrolled by as much, so the lines being read stay
 * where they are, and only a list at its very top moves with the bar.
 *
 * `roomRef` is the strip that holds the bar's room, a child of the dock;
 * `bandRef` the band under it.
 */
export function useDockTop(
  roomRef: RefObject<HTMLElement | null>,
  bandRef: RefObject<HTMLElement | null>,
  underBar: boolean,
) {
  const laidOut = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    const room = roomRef.current;
    if (!room || laidOut.current === underBar) return;
    const first = laidOut.current === null;
    laidOut.current = underBar;
    // Read before the room changes: a list that grows is clamped to its new end.
    const lists = Array.from(room.parentElement?.querySelectorAll(".ra-scrollarea") ?? [], (list) => ({
      list,
      top: list.scrollTop,
    }));
    const before = room.offsetHeight;
    room.style.height = underBar ? "var(--ra-reader-bar-height)" : "var(--ra-safe-top)";
    if (first) return;
    const moved = room.offsetHeight - before;
    if (moved === 0) return;
    const still = prefersReducedMotion();
    for (const { list, top } of lists) {
      if (top > 0) list.scrollTop = top + moved;
      const shifted = moved - (list.scrollTop - top);
      if (shifted !== 0 && !still) slideFrom(list.firstElementChild, -shifted);
    }
    if (!still) slideFrom(bandRef.current, -moved);
  }, [roomRef, bandRef, underBar]);
}
