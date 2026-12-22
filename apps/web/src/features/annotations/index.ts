/**
 * The annotations feature's public surface for other features (see the
 * `features-via-public-index` dependency rule).
 */

// The reader lists and searches a book's marks.
export type { Annotation, Highlight, Note } from "./lib/annotation-types";
export { isReaderMark } from "./lib/annotation-types";

// The reader's notes view lists marks with the shared row.
export { AnnotationRow } from "./components/AnnotationRow";

// The reader shows a passage's notes in this card.
export { NoteCard, type NoteCardExchange, type NoteCardProps } from "./components/NoteCard";

// A passage's mark, set from its note card, starts in the reader's remembered color.
export { getDefaultMarkColor } from "./lib/annotation-prefs";
