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
  /** The navigation's destination ids, in the order the measuring copy renders them. */
  ids: readonly string[];
  /** The current page's destination id, or null when it is not in the navigation. */
  activeId: string | null;
};

/** A fold, tagged with the destination list it was measured for. */
type Fold = { key: string; visible: string[] };

/**
 * How many utility icons fit beside the primary navigation. The navigation
 * renders at its natural width, so when the window narrows it is the ICON
 * CLUSTER that yields: trailing icons collapse into the dots overflow menu,
 * one by one, priority-plus style.
 *
 * On phones (`navFolding`) the navigation yields too, but only last: once no
 * icon is left beside it, the destinations that still do not fit fold into
 * the dots menu from the tail (see `fitPrimaryNav`), instead of hiding in a
 * scroll area with no visible edge. `navVisible` lists the ids to show, or
 * null when every destination fits. A fold measured for another list (a
 * destination added, removed or moved since) never applies: the render that
 * precedes the re-measure shows every destination rather than a stale set.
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
  const [fold, setFold] = useState<Fold | null>(null);
  const folding = navFolding !== undefined;
  // A string key, so the effect re-measures when the list or its order changes
  // (a reorder keeps the copy's total width, so no resize would report it)
  // but not when a new array arrives with the same entries.
  const idsKey = navFolding?.ids.join("\n") ?? "";
  const activeId = navFolding?.activeId ?? null;

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const ids = idsKey === "" ? [] : idsKey.split("\n");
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

      let nextFold: Fold | null = null;
      // The copy renders `ids` in the same commit, one button per destination.
      if (measured && items.length > 0 && items.length === ids.length && nav > room) {
        const rects = items.map((item) => item.getBoundingClientRect());
        const gap = rects.length > 1 ? rects[1]!.left - rects[0]!.right : 0;
        const visible = fitPrimaryNav(
          rects.map((rect) => rect.width),
          gap,
          room,
          activeId === null ? -1 : ids.indexOf(activeId),
        );
        if (visible.length < items.length) nextFold = { key: idsKey, visible: visible.map((index) => ids[index]!) };
      }
      setFold((current) =>
        current?.key === nextFold?.key && current?.visible.join("\n") === nextFold?.visible.join("\n")
          ? current
          : nextFold,
      );
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    for (const ref of [fixedLeftRef, navBoxRef, navMeasureRef]) {
      if (ref.current) observer.observe(ref.current);
    }
    return () => observer.disconnect();
  }, [itemCount, folding, idsKey, activeId]);

  const navVisible = fold !== null && fold.key === idsKey ? fold.visible : null;
  return { containerRef, fixedLeftRef, navBoxRef, navMeasureRef, rightSpacerRef, capacity, navVisible };
}
