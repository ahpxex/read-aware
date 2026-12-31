import { parseChapterLayout, type BookTextSnapshot, type ChapterLayout } from "@read-aware/core";
import type { SectionOutline } from "@/features/reader/runtime";

/**
 * A book's derived text, as stored (format 12; see `book-text-storage.ts` and
 * crates/store book_text.rs): one piece per section the extraction read, with
 * its search index, then the chapters cut from them, published together under
 * one generation.
 *
 * Chapter coordinates are those of v9/v10: the chapter map (reading order,
 * chapter level; see foliate-js chapter-map.ts) over navigation repaired or
 * rebuilt from headings by toc-synthesis.ts — at open, or here when the book
 * was too large to rebuild then — and each chapter's layout (blocks and
 * sentences) with the section slices it was built from.
 */

/** One slice of a section's raw text that a chapter was built from, and the offset in the chapter's text where it lands. */
export type ChapterSource = { sectionIndex: number; start: number; end: number; at: number };
export interface ExtractedChapter {
  title?: string;
  text: string;
  hrefs?: string[];
  /** Block and sentence offsets into `text` (see `ChapterLayout`). */
  layout: ChapterLayout;
  /** The section slices behind `text`, in order: how a position in a section becomes one in this chapter. */
  sources: ChapterSource[];
}
/** A published chapter without its text and layout: what lists, fences and locating read. */
export type ChapterMeta = {
  index: number;
  title?: string;
  /** Length of the chapter's text, in UTF-16 units. */
  chars: number;
  hrefs: string[];
  sources: ChapterSource[];
  /** How many blocks the chapter's layout addresses. */
  blocks: number;
  unit: ChapterLayout["unit"];
};
export type TextBoundary = { offset: number; href: string; title?: string };
/** Where a section's text is cut into chapters, and where its TOC targets are. */
export type PieceCuts = {
  starts: TextBoundary[];
  anchors: { offset: number; href: string }[];
  /** A paged book's page: the heading its first lines open with, if any (page-headings.ts). */
  pageHeading?: { offset: number; label: string } | null;
};
/** Offsets into a section's text where blocks begin, and which open headings. */
export type PieceLayout = {
  blocks: number[];
  headings?: { offset: number; level: number }[];
};
export type TextPiece = {
  sectionIndex: number;
  href?: string;
  text: string;
  cuts: PieceCuts;
  layout: PieceLayout;
  /** Headings read for navigation the opening left to extraction to rebuild. */
  outline?: SectionOutline;
  /**
   * What an in-book search of this section searches, folded as it folds it
   * (`documentSearchIndex` in foliate-js), so a search can skip the section
   * when the query is not in it. Absent, the section is always searched.
   */
  searchIndex?: { text: string; locale: string; hasText: boolean };
};
/** A stored section without its text: what cutting chapters plans with. */
export type PieceCutsRow = {
  sectionIndex: number;
  href?: string;
  chars: number;
  hasText: boolean;
  cuts: PieceCuts;
  outline?: SectionOutline;
};
/** A stored navigation entry. */
export type NavigationItem = { label: string; href: string; subitems?: NavigationItem[] };
export type TextFailure = { sectionIndex: number; code: string };

/** What a book's stored text holds, without the text. */
export type TextRun = {
  contentVersion: string;
  /** The stored generation: rebuilding starts a new one, and reads name the one they read. */
  generation: string;
  sectionCount: number;
  /** How many sections must be read. */
  required: number;
  /** How many of them were read. */
  completed: number;
  failures: TextFailure[];
  unsupported: number[];
  hasText: boolean;
  finalized: boolean;
  extractedAt: string;
  chapterCount: number;
};

export function textProgress(run: TextRun): NonNullable<BookTextSnapshot["progress"]> {
  return {
    total: run.required,
    completed: run.completed,
    failed: run.failures.length,
    unsupported: run.unsupported.length,
  };
}

export function sectionsComplete(run: Pick<TextRun, "required" | "completed">): boolean {
  return run.required > 0 && run.completed === run.required;
}

export function textComplete(run: TextRun): boolean {
  return run.finalized && sectionsComplete(run);
}

export function snapshotFromRun(bookId: string, run: TextRun): BookTextSnapshot {
  const complete = textComplete(run);
  return {
    bookId,
    contentVersion: run.contentVersion,
    status: complete
      ? "ready"
      : run.required === 0 || run.unsupported.length === run.required
        ? "unsupported"
        : "partial",
    text: run.hasText ? "available" : complete ? "textless" : "unknown",
    chapterCount: complete ? run.chapterCount : 0,
    progress: textProgress(run),
    ...(run.failures[0] ? { errorCode: run.failures[0].code } : {}),
  };
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const integer = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Navigation nests as deep as books do; a tree deeper than this is not a navigation. */
const MAX_NAVIGATION_DEPTH = 32;
function navigationItemsValid(value: unknown, depth: number): boolean {
  return (
    depth < MAX_NAVIGATION_DEPTH &&
    Array.isArray(value) &&
    value.every(
      (entry) =>
        object(entry) &&
        typeof entry.label === "string" &&
        typeof entry.href === "string" &&
        (entry.subitems === undefined || navigationItemsValid(entry.subitems, depth + 1)),
    )
  );
}
export function parseNavigation(value: unknown): NavigationItem[] | null {
  return navigationItemsValid(value, 0) ? (value as NavigationItem[]) : null;
}

export function parseSectionOutline(value: unknown): SectionOutline | null {
  return object(value) &&
    Array.isArray(value.lead) &&
    value.lead.every((line) => typeof line === "string") &&
    Array.isArray(value.headings) &&
    value.headings.every(
      (heading) =>
        object(heading) &&
        integer(heading.level) &&
        typeof heading.text === "string" &&
        (heading.id === null || typeof heading.id === "string") &&
        integer(heading.offset),
    )
    ? (value as SectionOutline)
    : null;
}

/** Ascending, unique offsets no greater than the text they index. */
function offsetsValid(value: unknown, length: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.every((offset, index) => integer(offset) && offset <= length && (index === 0 || offset > value[index - 1]))
  );
}

const pointValid = (point: unknown, length: number) =>
  object(point) &&
  integer(point.offset) &&
  point.offset <= length &&
  typeof point.href === "string" &&
  (point.title === undefined || typeof point.title === "string");

/** A stored section's cuts, checked against its length: a malformed row is no row. */
export function parsePieceCuts(value: unknown, length: number): PieceCuts | null {
  if (
    !object(value) ||
    !Array.isArray(value.starts) ||
    !Array.isArray(value.anchors) ||
    ![...value.starts, ...value.anchors].every((point) => pointValid(point, length))
  )
    return null;
  const heading = value.pageHeading;
  if (
    heading !== undefined &&
    heading !== null &&
    !(object(heading) && integer(heading.offset) && heading.offset <= length && typeof heading.label === "string")
  )
    return null;
  return value as PieceCuts;
}

export function parsePieceLayout(value: unknown, length: number): PieceLayout | null {
  if (!object(value) || !offsetsValid(value.blocks, length)) return null;
  if (
    value.headings !== undefined &&
    !(
      Array.isArray(value.headings) &&
      value.headings.every(
        (heading) => object(heading) && integer(heading.offset) && heading.offset <= length && integer(heading.level),
      )
    )
  )
    return null;
  return value as PieceLayout;
}

export function parseStoredLayout(value: unknown, length: number): ChapterLayout | null {
  return parseChapterLayout(value, length);
}

/** A chapter row's sources, checked against the run and the chapter. */
export function sourcesValid(sources: unknown, sectionCount: number, chars: number): sources is ChapterSource[] {
  return (
    Array.isArray(sources) &&
    sources.every(
      (source) =>
        object(source) &&
        integer(source.sectionIndex) &&
        source.sectionIndex < sectionCount &&
        integer(source.start) &&
        integer(source.end) &&
        source.start <= source.end &&
        integer(source.at) &&
        source.at <= chars,
    )
  );
}
