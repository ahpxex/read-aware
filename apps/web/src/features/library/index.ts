/**
 * The library feature's public surface for other features (see the
 * `features-via-public-index` dependency rule). Only what another feature
 * legitimately shares is exported here.
 */

// Plugins open book images through the same reader as the in-app lightbox.
export { readBookImage } from "./lib/book-images";
// The reader leases a book's prepared content like every other consumer.
export { acquireBookContent, BookSourceMissingError } from "./lib/book-content-source";
export type { BookContent, BookContentLease } from "./lib/book-content-source";
export type {
  BookMetadataPatch,
  Collection,
  LibraryBook,
  LibraryBookRow,
  ReaderProgress,
  ShelfSection,
} from "./lib/library-types";
// An open reader reads its book's stored position again to tell a newer place
// synced from another device from its own, ordering places as the shelf does.
export { getBookRecord } from "./lib/library-db";
export {
  type CfiSpan,
  cfiSpan,
  cfiSpansOverlap,
  compareCfiStarts,
  readingProgressFraction,
} from "./lib/library-progress";
// The library's books, for pickers outside the library (a plugin's book access).
export { libraryBooksAtom } from "./state/library-store";
// A reader standing by with a book lets go of it when its content is invalidated.
export { contentInvalidationRevision, observeContentInvalidation } from "./lib/content-invalidation";
// The assistant asks whether books can still be opened before proposing to remove shelf entries.
export { checkBookFiles } from "./lib/book-file-check";
// Annotation import anchors passages quoted by other reading apps.
export { locateBookQuotes, MAX_QUOTE_MATCHES } from "./lib/book-quote-location";
export type { BookQuoteLocations, BookQuoteMatch, BookQuoteResult } from "./lib/book-quote-location";
// The shelf offers "export original file" only for books with a file on this device.
export { canExportBook } from "./lib/book-export";
export { exportBookOriginals } from "./lib/export-book-originals";
// A book drawn small beside its name: the stats, the sync page.
export { BookFace } from "./components/BookFace";
