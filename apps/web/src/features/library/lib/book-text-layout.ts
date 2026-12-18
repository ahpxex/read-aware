/**
 * Between a book's sections and its chapters' text.
 *
 * A section is stored as its raw text (`TextPiece.text`); a chapter's text is
 * slices of those, joined and whitespace-collapsed. Block boundaries and reader
 * positions are known as raw section offsets, so both are carried across that
 * collapse here: at extraction to build each chapter's layout, and afterwards
 * to turn a position in a section into a position in a chapter.
 */
import type { BookTextLocation, ChapterPoint } from "@read-aware/core";
import type { ChapterMeta, ChapterSource } from "./book-text-record";

const WHITESPACE = /\s+/g;

/**
 * Collapse whitespace exactly as chapter text always has, and report where
 * each mark (an offset into the input) lands in the result. A mark inside
 * whitespace lands on the text that follows it; a mark with no text after it
 * lands at the end.
 */
export function collapseText(input: string, marks: readonly number[]): { text: string; at: number[] } {
  const text = input.replace(WHITESPACE, " ").trim();
  // Whitespace runs as [start, end) pairs, with the characters removed before each run's end.
  const starts: number[] = [];
  const ends: number[] = [];
  const removed: number[] = [];
  let dropped = 0;
  for (const match of input.matchAll(WHITESPACE)) {
    const start = match.index;
    const end = start + match[0].length;
    // A leading run disappears whole; any other keeps one space.
    dropped += start === 0 ? end - start : end - start - 1;
    starts.push(start);
    ends.push(end);
    removed.push(dropped);
  }
  const at = marks.map((mark) => {
    let low = 0,
      high = ends.length;
    // The first run that ends after the mark.
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (ends[middle]! <= mark) low = middle + 1;
      else high = middle;
    }
    const inside = low < starts.length && starts[low]! <= mark;
    const landing = inside ? ends[low]! : mark;
    const before = inside ? low : low - 1;
    return Math.min(text.length, Math.max(0, landing - (before >= 0 ? removed[before]! : 0)));
  });
  return { text, at };
}

/** Where page text has blank lines, they separate its blocks. */
export function pageTextBlocks(text: string): number[] {
  const blocks = [0];
  for (const match of text.matchAll(/\n[^\S\n]*\n\s*/g)) blocks.push(match.index + match[0].length);
  return blocks;
}

/**
 * The chapter position of a raw offset in a section. `edge` says which side of
 * whitespace the offset belongs to: a start moves forward onto the text that
 * follows, an end stays right after the text that precedes. Null when that
 * part of the section is in no chapter.
 */
function chapterPoint(
  text: string,
  sources: readonly { chapter: ChapterMeta; source: ChapterSource }[],
  raw: number,
  edge: "start" | "end",
): ChapterPoint | null {
  const position = Math.max(0, Math.min(text.length, raw));
  // The slice holding the position: a start on a slice boundary opens the
  // slice after it, an end on one closes the slice before it.
  let found: { chapter: ChapterMeta; source: ChapterSource } | null = null;
  for (const candidate of sources) {
    const { source } = candidate;
    const opened = edge === "end" && position > 0 ? source.start < position : source.start <= position;
    if (opened && (!found || source.start > found.source.start)) found = candidate;
  }
  if (!found || position > found.source.end) return null;
  const { chapter, source } = found;
  const slice = text.slice(source.start, position);
  const body = slice.trimStart();
  const collapsed = body.replace(WHITESPACE, " ").trimEnd();
  // A start moves past the single space that whitespace after the text became.
  const followsWhitespace = position >= source.end || /\s/.test(text[position]!) || body.length > body.trimEnd().length;
  const offset = source.at + collapsed.length + (edge === "start" && collapsed.length > 0 && followsWhitespace ? 1 : 0);
  return { chapterIndex: chapter.index, offset: Math.min(chapter.chars, offset) };
}

type SectionSlice = { chapter: ChapterMeta; source: ChapterSource };
/** Each published chapter list's slices by section, built once: reader positions are located all the time. */
const slicesBySection = new WeakMap<readonly ChapterMeta[], Map<number, readonly SectionSlice[]>>();

/**
 * The slices of one section that chapters were built from, in chapter order.
 * A chapter list is indexed on first use, so it must not change afterwards
 * (a published one never does).
 */
export function sectionSources(chapters: readonly ChapterMeta[], sectionIndex: number): readonly SectionSlice[] {
  let index = slicesBySection.get(chapters);
  if (!index) {
    const built = new Map<number, SectionSlice[]>();
    for (const chapter of chapters)
      for (const source of chapter.sources) {
        const slices = built.get(source.sectionIndex);
        if (slices) slices.push({ chapter, source });
        else built.set(source.sectionIndex, [{ chapter, source }]);
      }
    index = built;
    slicesBySection.set(chapters, index);
  }
  return index.get(sectionIndex) ?? [];
}

/**
 * The chapter positions of a raw range [start, end) in one section, given the
 * section's raw text and the chapter slices taken from it (`sectionSources`).
 * Null when no chapter holds that text.
 */
export function locateInSection(
  text: string,
  sources: readonly { chapter: ChapterMeta; source: ChapterSource }[],
  start: number,
  end: number,
): BookTextLocation | null {
  const from = chapterPoint(text, sources, start, "start");
  if (!from) return null;
  const to = end > start ? chapterPoint(text, sources, end, "end") : null;
  // An empty range, or one whose end collapses before its start, is a point.
  if (!to || to.chapterIndex < from.chapterIndex || (to.chapterIndex === from.chapterIndex && to.offset < from.offset))
    return { start: from, end: from };
  return { start: from, end: to };
}

/**
 * The inverse of `locateInSection`: the raw section ranges behind a range
 * [start, end) of a chapter's text, one per section the range runs through, in
 * reading order. `sectionText` gives a source section's raw text. The range is
 * taken to start and end on text; whitespace at its edges belongs to neither side.
 */
export async function sectionSpansOf(
  chapter: ChapterMeta,
  sectionText: (sectionIndex: number) => Promise<string | null>,
  start: number,
  end: number,
): Promise<{ sectionIndex: number; start: number; end: number }[]> {
  if (end <= start) return [];
  const spans: { sectionIndex: number; start: number; end: number }[] = [];
  for (const [index, source] of chapter.sources.entries()) {
    const until = chapter.sources[index + 1]?.at ?? chapter.chars;
    const from = Math.max(start, source.at);
    const to = Math.min(end, until);
    if (to <= from) continue;
    const text = await sectionText(source.sectionIndex);
    if (text === null) continue;
    // The raw offset of every character the slice contributes to the chapter text.
    const raw: number[] = [];
    let pending = false;
    for (let offset = source.start; offset < source.end; offset++) {
      if (/\s/.test(text[offset]!)) {
        pending = raw.length > 0;
        continue;
      }
      // Whitespace between two stretches of text became one space, standing where the run began.
      if (pending) raw.push(-1);
      pending = false;
      raw.push(offset);
    }
    const first = raw.slice(from - source.at, to - source.at).find((offset) => offset >= 0);
    const last = raw.slice(from - source.at, to - source.at).findLast((offset) => offset >= 0);
    if (first === undefined || last === undefined) continue;
    spans.push({ sectionIndex: source.sectionIndex, start: first, end: last + 1 });
  }
  return spans;
}

/**
 * The DOM range of an offset range [start, end) of `body.textContent`: the
 * inverse of measuring a range's offsets, in the offset space of a
 * section's stored text. Null when the offsets lie outside the document's text.
 */
export function sectionTextRange(body: Element, start: number, end: number): Range | null {
  const doc = body.ownerDocument;
  const walker = doc.createTreeWalker(body, 4 | 8 /* SHOW_TEXT | SHOW_CDATA_SECTION */);
  const range = doc.createRange();
  let offset = 0;
  let opened = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.nodeValue?.length ?? 0;
    if (!opened && start < offset + length) {
      range.setStart(node, start - offset);
      opened = true;
    }
    if (opened && end <= offset + length) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset += length;
  }
  return null;
}
