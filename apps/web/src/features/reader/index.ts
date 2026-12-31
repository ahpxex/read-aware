/**
 * The reader feature's public surface for other features (see the
 * `features-via-public-index` dependency rule). Only what another feature
 * legitimately shares is exported here. What needs no interface is in
 * `runtime.ts`.
 */

// The command palette offers back / forward through the open book's jumps.
export { useReadingHistory } from "./hooks/useReadingHistory";
export { stepReadingHistory } from "./lib/reading-history";

// A book's details and the highlights & notes page list marks the way the
// reader's notes view does.
export { ReaderNotesList, WINDOWED_FROM, type NotesListQuestions } from "./components/ReaderNotesList";
export { MarksBrowser } from "./components/MarksBrowser";
// The notes pages open a book's conversation beside the book for its chapter's questions.
export { createReaderPanelIntent, readerPanelIntentAtom } from "./state/panel-intent";
// A picture or figure in a reply opens in the viewer the book's own pictures use.
export { ReaderImageLightbox } from "./components/ReaderImageLightbox";
