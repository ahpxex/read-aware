/**
 * What an annotation import reads from another reading app, before it is
 * matched to a library book and placed in its text
 * (docs/features/annotation-import.md). Each source parser fills this shape;
 * nothing here has touched the library yet.
 */
import type { HighlightColor, HighlightStyle } from "@read-aware/core";

export type AnnotationSourceKind = "kindle" | "koreader" | "kobo";

export type ImportedAnnotation = {
  /** A passage marked, or a note — on a passage (`quote`) or on none. */
  kind: "highlight" | "note";
  /** The passage as the other app recorded it. */
  quote?: string;
  /** A note's text. */
  body?: string;
  /** When the other app recorded it (ISO 8601), when that is known for certain. */
  createdAt?: string;
  color?: HighlightColor;
  style?: HighlightStyle;
  /** The passage's place in the book as the other app counts it; orders a book's passages. */
  position?: number;
  /** The document the other app says the passage is in: a spine index, an href, or both. */
  section?: { index?: number; href?: string };
};

export type ImportedBook = {
  title: string;
  authors: string[];
  annotations: ImportedAnnotation[];
};

/** What a source held that the import does not bring over, by reason. */
export type ImportSkips = {
  /** Places marked without a passage (bookmarks, dog-ears). */
  bookmarks: number;
  /** Entries the other app wrote instead of a passage (Kindle's clipping limit). */
  placeholders: number;
  /** Entries in a form this import does not read. */
  unrecognized: number;
};

export type ImportedSource = {
  kind: AnnotationSourceKind;
  books: ImportedBook[];
  skipped: ImportSkips;
};

export const noSkips = (): ImportSkips => ({ bookmarks: 0, placeholders: 0, unrecognized: 0 });

/** Two sources read together (several picked files) report as one. */
export function addSkips(into: ImportSkips, from: ImportSkips): void {
  into.bookmarks += from.bookmarks;
  into.placeholders += from.placeholders;
  into.unrecognized += from.unrecognized;
}

/** Text compared the way the engine locates quotes: without whitespace or soft hyphens. */
export const compactText = (text: string) => text.replace(/[\s­]/gu, "");
