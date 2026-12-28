import { useLayoutEffect, type RefObject } from "react";

/** Opens a sideways scroller at its end, and again when what it holds changes width. */
export function useScrollToEnd(ref: RefObject<HTMLElement | null>, width: number) {
  useLayoutEffect(() => {
    const scroller = ref.current;
    if (scroller) scroller.scrollLeft = scroller.scrollWidth;
  }, [ref, width]);
}
