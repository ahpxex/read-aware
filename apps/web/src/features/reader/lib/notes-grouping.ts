/**
 * The notes list's order: bookmarks, highlights, notes, the questions asked
 * about the book and the marks on their answers together, grouped under their chapter in the contents' order
 * and newest first within each.
 */
import type { BookTocEntry, Bookmark } from "@read-aware/core";
import type { AnswerMarkEntry, Highlight, Note, QuestionThread } from "@/features/annotations";
import { normalizeHref } from "./epub-utils";
import type { TocEntry } from "./reader-types";

/** A bookmark, an annotation, a question thread or a mark on an answer: the notes list shows them interleaved. */
export type Mark =
  | { kind: "bookmark"; bookmark: Bookmark }
  | { kind: "annotation"; annotation: Highlight | Note }
  | { kind: "question"; thread: QuestionThread }
  | { kind: "answer-mark"; mark: AnswerMarkEntry };
export type MarkGroup = { label: string | null; items: Mark[] };

/** Where a mark sits and when it was made. */
function placeOf(mark: Mark): { chapterHref: string | null | undefined; at: string } {
  switch (mark.kind) {
    case "bookmark":
      return { chapterHref: mark.bookmark.chapterHref, at: mark.bookmark.createdAt };
    case "annotation":
      return { chapterHref: mark.annotation.chapterHref, at: mark.annotation.createdAt };
    // A thread counts from its latest question, which brings it back up.
    case "question":
      return { chapterHref: mark.thread.chapterHref, at: mark.thread.updatedAt };
    // Words of an answer belong where their question was asked.
    case "answer-mark":
      return { chapterHref: mark.mark.thread.chapterHref, at: mark.mark.createdAt };
  }
}

/** What grouping needs of a contents entry: where it points and its title. */
export type ChapterAnchor = Pick<TocEntry, "href" | "label">;

/**
 * The library's contents tree as chapter anchors in reading order (depth
 * first, as the contents list reads), for grouping marks outside the reader.
 * Entries with no resolved location cannot claim a mark and are skipped.
 */
export function chapterAnchorsFromToc(entries: readonly BookTocEntry[]): ChapterAnchor[] {
  const anchors: ChapterAnchor[] = [];
  const walk = (level: readonly BookTocEntry[]) => {
    for (const entry of level) {
      const href = entry.location?.href;
      if (href) anchors.push({ href, label: entry.label });
      walk(entry.children);
    }
  };
  walk(entries);
  return anchors;
}

/** Marks that map to no chapter fall into a trailing, unlabelled group. */
export function groupMarksByChapter(marks: readonly Mark[], tocEntries: readonly ChapterAnchor[]): MarkGroup[] {
  const sorted = [...marks].sort((a, b) => placeOf(b).at.localeCompare(placeOf(a).at));
  const groups: MarkGroup[] = [];
  const claimed = new Set<Mark>();
  for (const entry of tocEntries) {
    const key = normalizeHref(entry.href);
    const items = sorted.filter((mark) => {
      const href = placeOf(mark).chapterHref;
      return !!href && normalizeHref(href) === key && !claimed.has(mark);
    });
    if (items.length === 0) continue;
    items.forEach((mark) => claimed.add(mark));
    groups.push({ label: entry.label, items });
  }
  const rest = sorted.filter((mark) => !claimed.has(mark));
  if (rest.length > 0) groups.push({ label: null, items: rest });
  return groups;
}
