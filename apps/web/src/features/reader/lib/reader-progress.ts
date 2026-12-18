import type { TocEntry } from "./reader-types";

/**
 * A named position along the book. Backs the progress bar's chapter ticks and
 * the scrub readout that names where a drag would land.
 */
export type ProgressMark = {
  /** Position in the book, 0..1 — the scale `goToFraction` consumes. */
  fraction: number;
  label: string;
};

export const clampFraction = (value: number) => Math.min(1, Math.max(0, value));

/**
 * Chapter marks derived from the table of contents. Entries the engine could
 * not place are dropped. Several chapters packed into one spine file collapse
 * onto that file's start fraction, and the first of them (the shallowest, in
 * reading order) keeps the label — the engine exposes no finer granularity
 * without laying out the section, which a pointer move must not pay for.
 */
export function buildProgressMarks(entries: TocEntry[]): ProgressMark[] {
  const byFraction = new Map<number, ProgressMark>();

  for (const entry of entries) {
    if (entry.fraction == null) continue;
    const fraction = clampFraction(entry.fraction);
    if (byFraction.has(fraction)) continue;
    byFraction.set(fraction, { fraction, label: entry.label });
  }

  return [...byFraction.values()].sort((left, right) => left.fraction - right.fraction);
}

/** The mark a position falls in: the last one at or before it (`marks` sorted by fraction). */
export function findMarkAt(marks: ProgressMark[], fraction: number): ProgressMark | null {
  // Tolerance: fractions come back from the engine nudged by Number.EPSILON.
  const limit = fraction + 1e-9;
  let low = 0,
    high = marks.length;
  // The first mark past the position; the one before it is the answer.
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (marks[middle]!.fraction > limit) high = middle;
    else low = middle + 1;
  }
  return low > 0 ? marks[low - 1]! : null;
}

/**
 * Below this spacing ticks merge into a band no reader can tell apart, so the
 * bar draws at most one per gap: a book with tens of thousands of chapters
 * shows a few hundred notches, not a DOM node per chapter.
 */
export const MIN_TICK_GAP = 0.004;

/** The chapter ticks to draw: interior marks, at least `gap` apart (`marks` sorted by fraction). */
export function progressTicks(marks: ProgressMark[], gap = MIN_TICK_GAP): ProgressMark[] {
  const ticks: ProgressMark[] = [];
  for (const mark of marks) {
    if (mark.fraction <= 0 || mark.fraction >= 1) continue;
    const last = ticks[ticks.length - 1];
    if (!last || mark.fraction - last.fraction >= gap) ticks.push(mark);
  }
  return ticks;
}
