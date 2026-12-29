import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useAtom } from "jotai";
import { statsPlaceAtom } from "../state/stats-place";

const scrollerOf = (root: RefObject<HTMLElement | null>) =>
  root.current?.closest<HTMLElement>(".ra-scrollarea") ?? null;

/**
 * Keeps the page where the reader left it: back from a book it stands as it
 * did, and another month begins at its top. `ready` is when the page has the
 * height it had; before that there is nowhere to scroll to.
 */
export function useScrollPlace(root: RefObject<HTMLElement | null>, period: string, ready: boolean): void {
  const [place, setPlace] = useAtom(statsPlaceAtom);
  // Where the page was when it was left, not where it has been scrolled to since.
  const [left] = useState(place.scroll);
  const returned = useRef(false);
  useLayoutEffect(() => {
    const scroller = scrollerOf(root);
    if (!ready || returned.current || !scroller) return;
    returned.current = true;
    scroller.scrollTop = left;
  }, [root, ready, left]);

  const shown = useRef(period);
  useLayoutEffect(() => {
    if (shown.current === period) return;
    shown.current = period;
    returned.current = true;
    const scroller = scrollerOf(root);
    if (scroller) scroller.scrollTop = 0;
  }, [root, period]);

  useLayoutEffect(() => {
    const scroller = scrollerOf(root);
    return () => {
      if (scroller) setPlace((from) => ({ ...from, scroll: scroller.scrollTop }));
    };
  }, [root, setPlace]);
}
