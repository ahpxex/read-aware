import type { SwipeDirection } from "@read-aware/ui/swipe";

/** A page being swiped in beside the one it takes the place of. */
export type PageSwipe<T> = {
  from: T;
  to: T;
  /** Where `to` stands: 1 right of `from`, -1 left of it. */
  side: SwipeDirection;
  /** The finger has let go for `to`: it is the current page, and slides the rest of the way. */
  committed: boolean;
};

/**
 * The page a finger moving in `direction` brings in: the next one for a finger
 * moving left. None past either end, nor from a page that is not among them.
 */
export function pageBeside<T>(pages: readonly T[], page: T, direction: SwipeDirection): T | undefined {
  const index = pages.indexOf(page);
  return index < 0 ? undefined : pages[index - direction];
}

/** Whether the swipe still is about the page that shows: anything else that leads to a page ends it. */
export function swipeStands<T>(swipe: PageSwipe<T>, current: T): boolean {
  return current === (swipe.committed ? swipe.to : swipe.from);
}
