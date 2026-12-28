import type { Highlight } from "./annotation-types";

/**
 * The questions asked about one place in a book, as the notes lists show
 * them: summed up by the first of them and its answer, among the book's
 * highlights and notes, by the chapter it belongs to and when it was last
 * added to. The ai feature reads them from the book's conversation; the type
 * lives here, with the lists, so they need nothing of the agent.
 */
export interface QuestionThread {
  type: "question";
  /** Unique across books, and apart from any annotation's id. */
  id: string;
  bookId: string;
  /** The place in the book the questions are on, as the conversation names it. */
  placeKey: string;
  /** The passage asked about; null for a chapter's (or an unplaced) questions. */
  cfiRange: string | null;
  chapterHref: string | null;
  /** The passage, or a passage one of the chapter's questions quoted; "" when none. */
  text: string;
  /** The first question, the thread's summary with its answer; "" for one that only pointed at the passage. */
  question: string;
  /** The first answer's words, without its formatting. */
  answer: string;
  /** Every question with its answer in full, as Markdown, oldest first; an answer is "" while there is none. */
  exchanges: { question: string; answer: string }[];
  /** How many questions the thread holds. */
  count: number;
  createdAt: string;
  updatedAt: string;
  /** Every message of the thread: what deleting it removes. */
  messageIds: string[];
  /** Everything the thread says, for the lists' search. */
  searchText: string;
}

/** Words of an answer the reader marked: listed among the book's marks, and found in the thread the answer is in. */
export interface AnswerMarkEntry {
  type: "answer-mark";
  id: string;
  thread: QuestionThread;
  /** The answer they are words of, and the question it answers ("" for one that only pointed at the passage). */
  messageId: string;
  question: string;
  text: string;
  color: Highlight["color"];
  createdAt: string;
}
