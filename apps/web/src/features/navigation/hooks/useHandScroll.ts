import { useEffect, useState, type RefObject } from "react";
import { watchHandScroll } from "../lib/hand-scroll";

/** Whether the reader is scrolling the page in `contentRef`, while `enabled` (`watchHandScroll`). */
export function useHandScroll(contentRef: RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [scrolling, setScrolling] = useState(false);
  useEffect(() => {
    const content = contentRef.current;
    if (!content || !enabled) return;
    return watchHandScroll(content, setScrolling);
  }, [contentRef, enabled]);
  return scrolling;
}
