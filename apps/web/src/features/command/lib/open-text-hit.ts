import { foldPrinted, type BookTextHit } from "@read-aware/core";
import { userDomain } from "@/domain";
import { findPassage } from "@/domain/library";

/** How much of the text before the match a hit's snippet carries (`snippetAround`). */
const SNIPPET_LEAD = 160;
/** How far either side of the match the words that name the place reach. */
const AROUND = 48;

/**
 * The words around the match, as the book has them: the same few words stand
 * in many places of a chapter, and the line they are in does not.
 */
export function wordsAround({ snippet, offset }: BookTextHit, query: string): string {
  const cut = offset > SNIPPET_LEAD;
  const text = snippet.slice(cut ? 1 : 0);
  // Cut beside a character of two units, the snippet begins one unit earlier.
  const near = cut ? SNIPPET_LEAD : offset;
  const at = foldPrinted(text).indexOf(foldPrinted(query), Math.max(0, near - 1));
  const from = Math.max(0, (at < 0 ? near : at) - AROUND);
  const ends = snippet.endsWith("…") ? text.length - 1 : text.length;
  // A cut inside a character of two units would match nothing.
  return Array.from(text.slice(from, Math.min(ends, from + 2 * AROUND + query.length)))
    .filter((character, index, all) => (index > 0 && index < all.length - 1) || !/^[\uD800-\uDFFF]$/.test(character))
    .join("");
}

/** Opens the book where a search found the words. */
export async function openTextHit(hit: BookTextHit, query: string, signal?: AbortSignal): Promise<void> {
  const place = await findPassage(
    { bookId: hit.bookId, chapterIndex: hit.chapterIndex, quote: wordsAround(hit, query) },
    "user",
  );
  signal?.throwIfAborted();
  await userDomain.reading.commands.goTo(place, signal);
}
