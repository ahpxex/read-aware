/**
 * The reader feature's public surface without its interface: the rules other
 * features share with it. The library reads books while importing, backing up
 * and indexing, where there is no page, so what it needs stays apart from the
 * components the index exports, which listen to a window as they load.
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
// Library queries read a book's prepared content with the engine's content navigation.
export { loadContentNavigation } from "./lib/foliate-engine";

// The stats page and a book's details report reading time in the reader's own
// duration format.
export {
  type BookReadingStats,
  formatReadingDuration,
  getBookReadingStats,
  localDayKey,
  type ReadingStatsStore,
} from "./lib/reading-stats";

// Wherever a book's marks are listed or exported, they are grouped by chapter,
// filtered and searched with the reader's own matcher.
export { chapterAnchorsFromToc, groupMarksByChapter, type ChapterAnchor } from "./lib/notes-grouping";
export { filterMarks, type MarksFilter } from "./lib/marks-filter";

// What a content provider plugin answers with, which the reader opens as a book.
export type { VirtualBookContent } from "./lib/virtual-book";
