import { useEffect, useMemo, useState } from "react";
import type { LibraryBook } from "@/features/library";
import type { SpineColor } from "../lib/cover-color";
import { sampleCover } from "../lib/sample-cover";

type Colors = ReadonlyMap<string, SpineColor | null>;

/** By cover URL, which carries the cover's version: a color once found holds for the session. */
let known: Colors = new Map();
/** Covers read at once: a year may have a hundred, and the page has to stay quick. */
const LANES = 4;

/** The spine colors of `books` by book id; a book is missing until its cover is read, and when it has none. */
export function useSpineColors(books: readonly LibraryBook[]): ReadonlyMap<string, SpineColor> {
  const [colors, setColors] = useState(known);

  useEffect(() => {
    const waiting = [...new Set(books.flatMap(({ coverUrl }) => (coverUrl && !known.has(coverUrl) ? [coverUrl] : [])))];
    let current = true;
    const lane = async () => {
      for (let url = waiting.shift(); url && current; url = waiting.shift()) {
        const color = await sampleCover(url);
        known = new Map(known).set(url, color);
      }
    };
    // All at once: spines that took their colors one by one would flicker.
    void Promise.all(Array.from({ length: LANES }, lane)).then(() => {
      if (current) setColors(known);
    });
    return () => {
      current = false;
    };
  }, [books]);

  return useMemo(() => {
    const byBook = new Map<string, SpineColor>();
    for (const { id, coverUrl } of books) {
      const color = coverUrl ? colors.get(coverUrl) : null;
      if (color) byBook.set(id, color);
    }
    return byBook;
  }, [books, colors]);
}
