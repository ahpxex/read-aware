import { useEffect } from "react";

/**
 * The page behind a modal surface (Dialog, Sidebar, Settings) does not scroll.
 *
 * Modal surfaces stack, and they do not always close in the order they
 * opened: a page change closes Settings and the confirmation open over it
 * together, and React unmounts the lower one first. Each surface used to save
 * the body's overflow when it locked and put it back when it unlocked, so the
 * last one to unlock restored "hidden", the value it had saved from the
 * surface below, and the page stayed locked with nothing open. The locks are
 * counted instead: the first takes the page's own overflow, and the last to
 * go gives it back, whatever the order.
 */
let holders = 0;
let pageOverflow = "";

/** Locks the page's scroll; the returned function releases this hold once. */
export function lockBodyScroll(): () => void {
  if (holders === 0) {
    pageOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  holders += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders -= 1;
    if (holders === 0) document.body.style.overflow = pageOverflow;
  };
}

/** Holds the page's scroll lock while `active`. */
export function useBodyScrollLock(active: boolean): void {
  useEffect(() => (active ? lockBodyScroll() : undefined), [active]);
}
