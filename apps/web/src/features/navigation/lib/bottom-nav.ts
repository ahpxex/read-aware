import { fitPrimaryNav } from "./primary-nav-fit";

/** The most destinations a phone's bottom bar holds, each wide enough for its name and a thumb. */
export const BOTTOM_NAV_SLOTS = 5;

/**
 * The destinations of a phone's bottom bar, in the user's order, and those it
 * has no slot for, which the header's "More" menu lists. As in the header, the
 * page you are on is never one of the latter.
 */
export function splitBottomNav<T extends { topNav: string }>(
  destinations: readonly T[],
  activeTopNav: string,
): { shown: T[]; folded: T[] } {
  const shown = new Set(
    fitPrimaryNav(
      destinations.map(() => 1),
      0,
      BOTTOM_NAV_SLOTS,
      destinations.findIndex(({ topNav }) => topNav === activeTopNav),
    ),
  );
  return {
    shown: destinations.filter((_, index) => shown.has(index)),
    folded: destinations.filter((_, index) => !shown.has(index)),
  };
}
