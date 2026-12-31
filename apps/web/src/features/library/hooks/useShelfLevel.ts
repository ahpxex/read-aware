import { useLayoutEffect, useRef, useState, type RefObject } from "react";

const scrollerOf = (root: RefObject<HTMLElement | null>) =>
  root.current?.closest<HTMLElement>(".ra-scrollarea") ?? null;

/** Where the reader is on the shelf, from the whole of it inwards: a collection, a group of a grouping, or one in the other. */
export type ShelfLevel = readonly string[];

const isWithin = (level: ShelfLevel, outer: ShelfLevel) => outer.every((step, index) => level[index] === step);

/**
 * Moving between the shelf, one of its collections and one of its groups is a
 * page change, so it reads like one: the incoming level enters with the page
 * motion, a level further in opens at its top, and returning puts the outer
 * one back where the reader left it. The levels share the app's scroll area
 * (the `.ra-scrollarea` hosting `root`), which would otherwise carry one
 * level's offset into the other.
 *
 * Returns whether the level has changed since the view mounted: the first
 * level keeps the view's own entrance, and only a move between levels plays
 * the page motion.
 */
export function useShelfLevel(level: ShelfLevel, root: RefObject<HTMLElement | null>) {
  const [shown, setShown] = useState(level);
  const [moved, setMoved] = useState(false);
  /** The levels around the shown one, and where each was left. */
  const [left, setLeft] = useState<readonly { level: ShelfLevel; offset: number }[]>([]);
  const [offset, setOffset] = useState(0);
  if (shown.length !== level.length || !isWithin(level, shown)) {
    setShown(level);
    setMoved(true);
    setOffset(left.find((outer) => outer.level.length === level.length && isWithin(level, outer.level))?.offset ?? 0);
    // Read while the page still holds the old level: once the new one is in
    // the DOM, the scroll area has already clamped to its height.
    const leaving = { level: shown, offset: scrollerOf(root)?.scrollTop ?? 0 };
    setLeft([...left, leaving].filter((outer) => outer.level.length < level.length && isWithin(level, outer.level)));
  }

  const placed = useRef(shown);
  useLayoutEffect(() => {
    if (placed.current === shown) return;
    placed.current = shown;
    const scroller = scrollerOf(root);
    if (scroller) scroller.scrollTop = offset;
  }, [shown, root, offset]);

  return moved;
}
