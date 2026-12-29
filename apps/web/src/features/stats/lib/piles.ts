/**
 * A year as twelve piles of books. A pile is as high as the time read that
 * month, and a book in it as thick as its share; one read for long is a set of
 * volumes, so that a pile is made of books and not of blocks.
 */
import type { BookReading } from "./reading-record";

/** The highest pile, in px. */
const TALLEST = 288;
/** What an hour adds at most: the pile of someone who reads a little is low, not made of slabs. */
const HOUR = 24;
const THICKEST = 30;
/** Still a book, and still something to point at. */
const THINNEST = 4;
const GAP = 1;

export type Volume = {
  key: string;
  bookId: string;
  /** All the book was read that month, of which this volume is a part. */
  ms: number;
  /** 0 for the book's first volume in the pile. */
  part: number;
  height: number;
  /** Its width in % of the pile's, and how far it is pushed out of line in px: no pile is stacked true. */
  width: number;
  slip: number;
};

function hash(text: string): number {
  let value = 5381;
  for (const letter of text) value = ((value << 5) + value + letter.codePointAt(0)!) >>> 0;
  return value;
}

export function stackPiles(months: readonly (readonly BookReading[])[]): { piles: Volume[][]; height: number } {
  const longest = Math.max(0, ...months.map((readings) => readings.reduce((sum, { ms }) => sum + ms, 0)));
  const perMs = longest > 0 ? Math.min(TALLEST / longest, HOUR / 3_600_000) : 0;
  const piles = months.map((readings, month) =>
    readings.flatMap(({ bookId, ms }) => {
      const parts = Math.max(1, Math.ceil((ms * perMs) / THICKEST));
      return Array.from({ length: parts }, (_, part): Volume => {
        const chance = hash(`${bookId}/${month}/${part}`);
        return {
          key: `${bookId}/${part}`,
          bookId,
          ms,
          part,
          height: Math.max(THINNEST, Math.round((ms * perMs) / parts) - GAP),
          // Volumes of one book are one size.
          width: 86 + (hash(bookId) % 9),
          slip: (chance % 9) - 4,
        };
      });
    }),
  );
  const height = Math.max(0, ...piles.map((pile) => pile.reduce((sum, volume) => sum + volume.height + GAP, 0)));
  return { piles, height };
}
