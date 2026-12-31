/**
 * The annotations feature's public surface for other features (see the
 * `features-via-public-index` dependency rule).
 */

// The reader lists and searches a book's marks.
export type { Annotation, Highlight, Note, Observed } from "./lib/annotation-types";
export { isReaderMark } from "./lib/annotation-types";

// The reader's notes view lists marks, and the questions asked about the book, with the shared rows.
export { AnnotationRow } from "./components/AnnotationRow";
export { QuestionThreadRow } from "./components/QuestionThreadRow";
export { AnswerMarkRow } from "./components/AnswerMarkRow";
// The notes lists show the questions asked about a book among its marks (the ai feature reads them).
export type { AnswerMarkEntry, QuestionThread } from "./lib/question-thread";
export { type Mark as NotesListMark } from "./lib/marks-by-book";

// A mark or a note deleted from a list goes at once and is offered back.
export { useMarkRemoval, useRemovedMarkNotice } from "./hooks/useMarkRemoval";

// Lists and cards quote a passage without doubling the quotation marks of dialogue.
export { quotePassage } from "./lib/quote-passage";

// The reader shows a passage's notes in this card.
export { NoteCard, type NoteCardProps, type NoteCardTalk } from "./components/NoteCard";
// What was talked over about a place, as an entry of its thread: in that card and in the notes panel.
export { ExchangeEntry, type ThreadExchange } from "./components/ExchangeEntry";

// A new mark, in a book or on a reply, starts in the reader's remembered color, and recoloring one moves it.
export { getDefaultMarkColor, MARK_COLORS, setDefaultMarkColor } from "./lib/annotation-prefs";
// What the mark colors look like, as a swatch or a wash and as a thin rule.
export { HIGHLIGHT_COLORS, NEUTRAL_STROKE, UNDERLINE_STROKE } from "./lib/mark-colors";
