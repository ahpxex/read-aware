import { findTocIndexForHref } from "./epub-utils";
import type { TocEntry } from "./reader-types";

export const MAX_READING_CURSOR_TEXT_CHARS = 1_800;

const clampFraction = (value: number) => Math.max(0, Math.min(1, value));

/** A bounded, whitespace-normalized copy of the text visible in the viewport. */
export function normalizeReadingCursorText(
  value: string,
  maxChars = MAX_READING_CURSOR_TEXT_CHARS,
): string | undefined {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  if (maxChars <= 0) return undefined;
  if (text.length <= maxChars) return text;
  const separator = " … ";
  if (maxChars <= separator.length) return text.slice(0, maxChars);
  const available = Math.max(0, maxChars - separator.length);
  const head = Math.ceil(available / 2);
  const tail = Math.floor(available / 2);
  return `${text.slice(0, head)}${separator}${tail > 0 ? text.slice(-tail) : ""}`;
}

/** A contents entry's own stretch of the book, up to the next heading, as fractions of the whole. */
export type ChapterSpan = { start: number; end: number };

/**
 * Where the TOC entry at `chapterHref` starts and ends, on the same
 * size-weighted fraction scale as foliate. Duplicate ticks are skipped because
 * several TOC headings can resolve to the same document boundary. Null while
 * the entries' places are not known, and for an entry without one.
 */
export function chapterSpanAt(entries: TocEntry[], chapterHref: string | null): ChapterSpan | null {
  const index = findTocIndexForHref(entries, chapterHref);
  const start = entries[index]?.fraction;
  if (start === undefined) return null;
  // The next entry that starts further along; most chapters' next entry does.
  let end: number | undefined;
  for (let next = index + 1; next < entries.length; next++) {
    const fraction = entries[next]!.fraction;
    if (fraction !== undefined && fraction > start) {
      end = fraction;
      break;
    }
  }
  const boundary = end ?? 1;
  return boundary > start ? { start, end: boundary } : null;
}

/** Estimated progress through the TOC entry at `chapterHref`, 0..1. */
export function chapterProgressAt(
  entries: TocEntry[],
  chapterHref: string | null,
  bookProgress: number,
): number | undefined {
  const span = chapterSpanAt(entries, chapterHref);
  return span ? clampFraction((bookProgress - span.start) / (span.end - span.start)) : undefined;
}
