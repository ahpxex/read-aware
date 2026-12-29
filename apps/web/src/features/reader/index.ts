/**
 * The reader feature's public surface for other features (see the
 * `features-via-public-index` dependency rule). Only what another feature
 * legitimately shares is exported here.
 */

// Navigation repair: the reader rebuilds a deficient TOC as a book opens, and
// text extraction rebuilds it for books too large to do so then.
export {
  navigationFromOutlines,
  navigationState,
  readSectionOutline,
  type SectionHeading,
  type SectionOutline,
} from "./lib/toc-synthesis";

// Settings uses the same touch motion for its mobile back navigation.
export { usePanelSwipeDismiss } from "./hooks/usePanelSwipeDismiss";

// The command palette offers back / forward through the open book's jumps.
export { useReadingHistory } from "./hooks/useReadingHistory";
export { stepReadingHistory } from "./lib/reading-history";

// The stats page and a book's details report reading time in the reader's own
// duration format.
export {
  type BookReadingStats,
  formatReadingDuration,
  getBookReadingStats,
  localDayKey,
  type ReadingStatsStore,
} from "./lib/reading-stats";

// A book's details and the highlights & notes page list marks the way the
// reader's notes view does — grouped by chapter, filtered and searched with
// the reader's own matcher.
export { ReaderNotesList, WINDOWED_FROM, type NotesListQuestions } from "./components/ReaderNotesList";
export { chapterAnchorsFromToc, groupMarksByChapter, type ChapterAnchor } from "./lib/notes-grouping";
export { MarksBrowser } from "./components/MarksBrowser";
// The notes page exports what its list shows.
export { filterMarks, type MarksFilter } from "./lib/marks-filter";
// The notes pages open a book's conversation beside the book for its chapter's questions.
export { createReaderPanelIntent, readerPanelIntentAtom } from "./state/panel-intent";
// Library queries read a book's prepared content with the engine's content navigation.
export { loadContentNavigation } from "./lib/foliate-engine";
