import type { BookProgress, LibraryBook, ReadingStatus } from "./library-types";

/** How far into the book a position is, 0..1: by its location count where it
 * has one, otherwise by its rounded percentage. */
export function readingProgressFraction(progress: NonNullable<BookProgress>): number {
  return progress.currentLocation >= 0 && progress.totalLocations > 0
    ? Math.max(0, Math.min(1, progress.currentLocation / progress.totalLocations))
    : Math.max(0, Math.min(100, progress.progressPercent)) / 100;
}

/** Same text-CFI start key as storage/reading_progress.rs. Endpoints describe
 * visible ranges and must not turn a viewport resize into forward reading. */
const cfiStart = (value: string) => cfiPoint(value, 1);

/** Where a CFI starts (`end` 1) or ends (`end` 2); a point is both. */
function cfiPoint(value: string, end: 1 | 2): number[][][] | null {
  if (!value.startsWith("epubcfi(") || !value.endsWith(")")) return null;
  let stripped = "",
    assertion = false,
    escaped = false;
  for (const char of value.slice(8, -1)) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "^") {
      escaped = true;
      continue;
    }
    if (char === "[") {
      assertion = true;
      continue;
    }
    if (char === "]") {
      assertion = false;
      continue;
    }
    if (!assertion) stripped += char;
  }
  if (assertion || escaped) return null;
  const parts = stripped.split(",");
  const point = parts.length === 1 ? parts[0]! : parts.length === 3 ? parts[0]! + parts[end]! : null;
  if (point === null) return null;
  const paths: number[][][] = [];
  for (const path of point.split("!")) {
    if (!path.startsWith("/")) return null;
    const steps: number[][] = [];
    for (const step of path.slice(1).split("/")) {
      if (!/^\d+(?::\d+)?$/.test(step)) return null;
      const [index, offset = 0] = step.split(":").map(Number);
      steps.push([index!, offset]);
    }
    paths.push(steps);
  }
  return paths;
}

function comparePath(left: number[][][], right: number[][][]): number {
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const a = left[i]!,
      b = right[i]!;
    for (let j = 0; j < Math.min(a.length, b.length); j++) {
      const difference = a[j]![0]! - b[j]![0]! || a[j]![1]! - b[j]![1]!;
      if (difference) return difference;
    }
    if (a.length !== b.length) return a.length - b.length;
  }
  return left.length - right.length;
}

/** The order of two CFIs by where they start (a range by its start), or null
 * when either is not a CFI. */
export function compareCfiStarts(left: string, right: string): number | null {
  const a = cfiStart(left),
    b = cfiStart(right);
  return a && b ? comparePath(a, b) : null;
}

/** A range CFI read once, for comparing it with many others. */
export type CfiSpan = { start: number[][][]; end: number[][][] };

/** Where a range CFI starts and ends, or null when it is not a CFI. */
export function cfiSpan(value: string): CfiSpan | null {
  const start = cfiPoint(value, 1),
    end = cfiPoint(value, 2);
  return start && end ? { start, end } : null;
}

/** Whether two ranges share any text; ranges that only meet do not. */
export function cfiSpansOverlap(a: CfiSpan, b: CfiSpan): boolean {
  return comparePath(a.start, b.end) < 0 && comparePath(b.start, a.end) < 0;
}

/** The position order native storage uses to break ties between observations
 * made at the same instant (`ra_progress_compare`); the shared fixtures keep
 * both sides in agreement. The resume position itself is decided by WHEN a
 * position was observed, not by this order. */
export function compareReadingProgress(left: NonNullable<BookProgress>, right: NonNullable<BookProgress>): number {
  const distance = readingProgressFraction(left) - readingProgressFraction(right);
  if (distance) return distance;
  const leftLocator = left.cfi ?? left.href ?? "",
    rightLocator = right.cfi ?? right.href ?? "";
  const a = cfiStart(leftLocator),
    b = cfiStart(rightLocator);
  const precise = a && b ? comparePath(a, b) : Number(!!a) - Number(!!b);
  if (precise) return precise;
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const anchors = compare(leftLocator, rightLocator) || compare(left.href ?? "", right.href ?? "");
  if (anchors) return anchors;
  // The reading mode's resting unit breaks the last tie, as natively.
  const leftUnit = left.readingMode?.cfi ?? "",
    rightUnit = right.readingMode?.cfi ?? "";
  const c = cfiStart(leftUnit),
    d = cfiStart(rightUnit);
  return (c && d ? comparePath(c, d) : Number(!!c) - Number(!!d)) || compare(leftUnit, rightUnit);
}

export function getReadingStatus(progressPercent: number): ReadingStatus {
  if (progressPercent >= 100) return "finished";
  if (progressPercent > 0) return "reading";
  return "unread";
}

/** The reader just observed `progress`: it is the newest observation this
 * device has, so the shelf follows it — forward or back — exactly as the
 * projection will once the session flushes. A guard that kept the farther
 * position here (0.6.0–0.6.2) left the shelf and the reopened book on a page
 * the reader had deliberately left. The status follows the percentage, as in
 * the projection (`apply_position` in storage/apply.rs), except where the
 * reader's own word stands: a finished book stays finished as they turn on, and
 * one they said they are not done with stays unfinished while they are still at
 * its end. Arriving at the end is what finishes a book. */
export function createProgressPatch(
  book: LibraryBook,
  progress: BookProgress,
  timestamp = new Date().toISOString(),
): LibraryBook {
  const progressPercent = progress ? Math.max(0, Math.min(100, Math.round(progress.progressPercent))) : 0;
  const wasFinished = book.readingStatus === "finished";
  const reached = getReadingStatus(progressPercent);
  const arrived = reached === "finished" && book.progressPercent < 100;
  const readingStatus = wasFinished || (reached === "finished" && !arrived) ? book.readingStatus : reached;

  return {
    ...book,
    progress,
    progressPercent,
    readingStatus,
    finishedAt: wasFinished ? (book.finishedAt ?? null) : arrived ? timestamp : null,
    updatedAt: timestamp,
    lastOpenedAt: timestamp,
  };
}

/** The reader said the book is finished, or is not, wherever they are in it (`book.finished` in storage/apply.rs). */
export function createFinishedPatch(book: LibraryBook, finished: boolean, timestamp: string): LibraryBook {
  if (finished)
    return {
      ...book,
      readingStatus: "finished",
      finishedAt: (book.readingStatus === "finished" && book.finishedAt) || timestamp,
      updatedAt: timestamp,
    };
  return {
    ...book,
    readingStatus: book.progressPercent > 0 ? "reading" : "unread",
    finishedAt: null,
    updatedAt: timestamp,
  };
}
