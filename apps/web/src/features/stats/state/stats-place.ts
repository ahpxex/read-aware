import { atom } from "jotai";

export type StatsPlace = {
  view: "month" | "year";
  /** `YYYY-MM`; null for the latest with reading, whichever that is by then. */
  month: string | null;
  /** The day opened in that month. */
  day: string | null;
  /** `YYYY`, or null as for `month`. */
  year: string | null;
  /** The book followed through that year. */
  book: string | null;
};

/**
 * What the stats page shows. Held above the page, for the session only: a book
 * opened from a day is closed onto that day again.
 */
export const statsPlaceAtom = atom<StatsPlace>({ view: "month", month: null, day: null, year: null, book: null });
