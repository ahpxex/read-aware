import { useLayoutEffect, useRef, useState } from "react";
import { fitPrimaryNav } from "../lib/primary-nav-fit";

/** Uniform header icon geometry: size-sm IconButton + the cluster's gap. */
const ITEM_WIDTH = 32;
const ITEM_GAP = 6;
const DOTS_WIDTH = 32;
/** Breathing room so items collapse a step before they would touch. */
const SAFETY_MARGIN = 12;

/** Phones fold the primary navigation once the icons are gone. */
type NavFolding = {
  /** The current page's index in the navigation, or -1. */
  activeIndex: number;
};

/**
 * How many utility icons fit beside the primary navigation. The navigation
 * renders at its natural width, so when the window narrows it is the ICON
 * CLUSTER that yields: trailing icons collapse into the dots overflow menu,
 * one by one, priority-plus style.
 *
 * On phones (`navFolding`) the navigation yields too, but only last: once no
 * icon is left beside it, the destinations that still do not fit fold into
 * the dots menu from the tail (see `fitPrimaryNav`), instead of hiding in a
 * scroll area with no visible edge. `navVisible` lists the indices to show,
 * or null when every destination fits.
 *
 * Capacity is derived arithmetically from the fixed geometry above and the
 * navigation's NATURAL width, never from the cluster or the folded navigation
 * themselves, so the answer never depends on its own outcome (no resize
 * feedback loop). On phones the natural widths come from `navMeasureRef`, an
 * invisible copy of the full navigation; elsewhere from the navigation box.
 */
export function useHeaderClusterCapacity(itemCount: number, navFolding?: NavFolding) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fixedLeftRef = useRef<HTMLSpanElement | null>(null);
  const navBoxRef = useRef<HTMLDivElement | null>(null);
  const navMeasureRef = useRef<HTMLDivElement | null>(null);
  const rightSpacerRef = useRef<HTMLDivElement | null>(null);
  const [capacity, setCapacity] = useState(itemCount);
  const [navVisible, setNavVisible] = useState<number[] | null>(null);
  const folding = navFolding !== undefined;
  const activeIndex = navFolding?.activeIndex ?? -1;

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const measure = () => {
      const styles = getComputedStyle(container);
      const content = container.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight);
      const fixedLeft = fixedLeftRef.current?.getBoundingClientRect().width ?? 0;
      const rightSpacer = rightSpacerRef.current?.getBoundingClientRect().width ?? 0;
      // Room for the navigation and the icons together, the dots menu aside.
      const room = content - fixedLeft - rightSpacer - DOTS_WIDTH - SAFETY_MARGIN;

      const measured = folding ? navMeasureRef.current : null;
      const items = measured ? [...measured.querySelectorAll<HTMLElement>("button")] : [];
      const navBox = navBoxRef.current;
      // The measuring copy's width, or the box's scrollWidth (not clientWidth):
      // the nav's NATURAL width, even while the center track clips it.
      const nav = measured
        ? measured.getBoundingClientRect().width
        : navBox
          ? Math.max(navBox.scrollWidth, navBox.clientWidth)
          : 0;

      const fits = Math.floor((room - nav + ITEM_GAP) / (ITEM_WIDTH + ITEM_GAP));
      const nextCapacity = Math.max(0, Math.min(itemCount, fits));
      setCapacity((current) => (current === nextCapacity ? current : nextCapacity));

      let nextVisible: number[] | null = null;
      if (measured && items.length > 0 && nav > room) {
        const rects = items.map((item) => item.getBoundingClientRect());
        const gap = rects.length > 1 ? rects[1]!.left - rects[0]!.right : 0;
        const visible = fitPrimaryNav(
          rects.map((rect) => rect.width),
          gap,
          room,
          activeIndex,
        );
        if (visible.length < items.length) nextVisible = visible;
      }
      setNavVisible((current) => (current?.join() === nextVisible?.join() ? current : nextVisible));
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    for (const ref of [fixedLeftRef, navBoxRef, navMeasureRef]) {
      if (ref.current) observer.observe(ref.current);
    }
    return () => observer.disconnect();
  }, [itemCount, folding, activeIndex]);

  return { containerRef, fixedLeftRef, navBoxRef, navMeasureRef, rightSpacerRef, capacity, navVisible };
}
