import { atom } from "jotai";

export type StatsPlace = {
  /** `YYYY` or `YYYY-MM`; null for the latest year with something in it, whichever that is by then. */
  period: string | null;
  /** How far down the page was scrolled when it was left. */
  scroll: number;
};

/**
 * What the stats page shows. Held above the page, for the session only: a book
 * opened from a day is closed onto that day again.
 */
export const statsPlaceAtom = atom<StatsPlace>({ period: null, scroll: 0 });
