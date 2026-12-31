import { AppError } from "./errors";
import type { AnnotationItem } from "./read-models";

export type AnnotationPageQuery = {
  bookId?: string;
  kind?: AnnotationItem["kind"];
  query?: string;
  /** 1..100 rows; defaults to 20. Page may stop earlier at 1 MiB; follow nextCursor. */
  limit?: number;
  /** Opaque bookmark bound to bookId, kind and normalized query, not a grant. */
  cursor?: string;
};
export type AnnotationPage = {
  /** Each complete item is limited to 512 KiB encoded native JSON. Oversize rejects, never truncates. */
  items: AnnotationItem[];
  nextCursor: string | null;
  /**
   * Newest first by createdAt/id. Each page reads current storage, not a frozen
   * export snapshot. Deleting the boundary row does not invalidate its cursor;
   * edits can change filter membership behind it. Restart to see newer rows.
   */
  consistency: "live";
};

/** Annotations 2.3: one book's notes as the document the notes page exports. */
export type BookNotesDocument = {
  bookId: string;
  title: string;
  author: string | null;
  /** `<title>.md`, in a form every file system takes. Two books of one title share it. */
  filename: string;
  /** Markdown in the app's language: the book, its chapters, and in reading order each passage
   * with what the reader wrote and asked about it. */
  text: string;
  /** The same while the marks, notes and questions are, in every language and on every device. */
  revision: string;
  /** Whether the marks stand under chapter headings. They do not where this device cannot read the
   * book's contents, such as one whose file it does not have. */
  chapters: boolean;
  highlights: number;
  notes: number;
  /** Places asked about, each with its questions and answers; 0 without conversations:read. */
  questions: number;
};

export function normalizeAnnotationPageQuery(input: AnnotationPageQuery = {}): AnnotationPageQuery & { limit: number } {
  const invalid = () => new AppError("annotations/invalid-input", "Invalid annotation page query");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid();
  if (
    input.bookId !== undefined &&
    (typeof input.bookId !== "string" || !input.bookId.trim() || input.bookId.length > 512)
  )
    throw invalid();
  if (input.kind !== undefined && !["highlight", "note", "ask"].includes(input.kind)) throw invalid();
  if (input.query !== undefined && (typeof input.query !== "string" || input.query.length > 500)) throw invalid();
  if (input.cursor !== undefined && (typeof input.cursor !== "string" || !input.cursor || input.cursor.length > 8192)) {
    throw new AppError("annotations/invalid-cursor", "Invalid annotation page cursor");
  }
  const limit = input.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw invalid();
  return {
    bookId: input.bookId,
    kind: input.kind,
    query: input.query?.trim() || undefined,
    limit,
    cursor: input.cursor,
  };
}
