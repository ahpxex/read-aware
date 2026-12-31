/**
 * One book's notes as the document the notes page exports, for whoever writes
 * them somewhere (the page's export, a plugin that keeps them in a folder):
 * the same words, chapters and file name everywhere.
 */
import type { BookNotesDocument } from "@read-aware/core";
import { userDomain } from "@/domain";
import { chapterAnchorsFromToc, type ChapterAnchor } from "@/features/reader/runtime";
import { i18n } from "@/i18n";
import { createLogger } from "@/platform/logger";
import { listAnnotations } from "./annotation-db";
import { isReaderMark } from "./annotation-types";
import type { Mark } from "./marks-by-book";
import { notesDocument, notesFilename, type NotesDocumentWords } from "./notes-document";
import type { QuestionThread } from "./question-thread";

const log = createLogger("book-notes");

/** The document's own words, in the app's language. */
export function notesDocumentWords(): NotesDocumentWords {
  const t = i18n.getFixedT(null, "reader");
  return {
    question: (text) => t("marks.export.question", { text }),
    answer: t("marks.export.answer"),
  };
}

/**
 * A book's chapters for its notes, or none when they cannot be read (its file
 * is not on this device): its notes are then written without chapter headings,
 * as the page lists them.
 */
export async function bookChapters(bookId: string, signal?: AbortSignal): Promise<ChapterAnchor[]> {
  try {
    const toc = await userDomain.library.queries.books.getNavigationToc(bookId, signal);
    return chapterAnchorsFromToc(toc.entries);
  } catch (error) {
    signal?.throwIfAborted();
    log.warn("reading the contents for a book's notes failed", error);
    return [];
  }
}

/**
 * The document of one book in the library, `null` when it has left. The
 * questions asked about it come from the caller, who reads the conversations.
 */
export async function bookNotesDocument(
  bookId: string,
  questions: readonly QuestionThread[],
  signal?: AbortSignal,
): Promise<BookNotesDocument | null> {
  const book = await userDomain.library.queries.books.get(bookId);
  signal?.throwIfAborted();
  if (!book) return null;
  const marks: Mark[] = [...(await listAnnotations({ bookId })).filter(isReaderMark), ...questions];
  signal?.throwIfAborted();
  const chapters = marks.length > 0 ? await bookChapters(bookId, signal) : [];
  signal?.throwIfAborted();
  const count = (type: Mark["type"]) => marks.filter((mark) => mark.type === type).length;
  return {
    bookId,
    title: book.title,
    author: book.author ?? null,
    filename: notesFilename(book.title),
    text: notesDocument([{ title: book.title, author: book.author, chapters, marks }], notesDocumentWords()),
    revision: await sourceRevision(book.title, book.author, marks),
    chapters: chapters.length > 0,
    highlights: count("highlight"),
    notes: count("note"),
    questions: count("question"),
  };
}

/** The library's books with a highlight, a note or one of the questions `asked`. */
export async function booksWithNotes(asked: readonly string[], signal?: AbortSignal): Promise<string[]> {
  const marked = new Set((await listAnnotations()).filter(isReaderMark).map((mark) => mark.bookId));
  for (const bookId of asked) marked.add(bookId);
  signal?.throwIfAborted();
  if (marked.size === 0) return [];
  // Marks outlive their book, so that one added again has them back.
  const books = await userDomain.library.queries.books.list();
  signal?.throwIfAborted();
  return books.filter((book) => marked.has(book.id)).map((book) => book.id);
}

/** Names what the document is made from, apart from its language and from what this device can read of the book. */
async function sourceRevision(title: string, author: string | undefined, marks: readonly Mark[]): Promise<string> {
  const source = marks
    .map((mark) => [
      mark.id,
      mark.createdAt,
      mark.cfiRange,
      mark.text,
      mark.type === "note" ? mark.content : mark.type === "question" ? mark.exchanges : null,
    ])
    .map((mark) => JSON.stringify(mark))
    .sort();
  const bytes = new TextEncoder().encode(JSON.stringify([title, author ?? null, source]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
