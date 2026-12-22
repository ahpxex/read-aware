import type { Highlight, Note } from "./annotation-types";
import type { QuestionThread } from "./question-thread";

/**
 * What the notes lists show of a book: its highlights and notes, and the
 * questions asked about it — a question and its answer are a note on the book
 * as much as one written in the margin.
 */
export type Mark = Highlight | Note | QuestionThread;

/** When a mark was made; a thread counts from its latest question, which brings it back up. */
export const markTime = (mark: Mark) => (mark.type === "question" ? mark.updatedAt : mark.createdAt);

/** One book's marks, newest first; `book` is null when the book has left the library. */
export type BookMarks<TBook> = { bookId: string; book: TBook | null; marks: Mark[] };

/**
 * Marks by book, for the highlights & notes page: the most recently marked
 * book first, each book's marks newest first. The list comes from the marks
 * themselves, not the library, so a book removed since still shows its marks
 * (with `book` null) rather than dropping them from view.
 */
export function groupMarksByBook<TBook extends { id: string }>(
  marks: readonly Mark[],
  books: readonly TBook[],
): BookMarks<TBook>[] {
  const library = new Map(books.map((book) => [book.id, book]));
  const groups = new Map<string, BookMarks<TBook>>();
  const newestFirst = [...marks].sort((a, b) => markTime(b).localeCompare(markTime(a)));
  for (const mark of newestFirst) {
    let group = groups.get(mark.bookId);
    if (!group) {
      group = { bookId: mark.bookId, book: library.get(mark.bookId) ?? null, marks: [] };
      groups.set(mark.bookId, group);
    }
    group.marks.push(mark);
  }
  return [...groups.values()];
}
