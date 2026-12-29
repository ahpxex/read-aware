/**
 * Rows as the desktop app's commands answer them, with every field Rust
 * writes: the native shell holds a test's answers to the IPC contract
 * (`tests/helpers/native-contract.ts`), which has no optional fields where
 * serde has none. A test names what it is about and takes the rest from here.
 */
import type { LibraryBookRow } from "@/features/library/lib/library-types";

/** A `books` row as `library_load` / `library_get_book` answer it: an unread EPUB with no cover. */
export function libraryBookRow(id: string, patch: Partial<LibraryBookRow> = {}): LibraryBookRow {
  return {
    id,
    title: id,
    author: "",
    format: "epub",
    fileName: `${id}.epub`,
    mimeType: "application/epub+zip",
    fileSize: 1024,
    sourcePath: null,
    metadataStatus: "settled",
    coverStatus: "none",
    coverBlobKey: null,
    coverLocal: false,
    coverVersion: null,
    shownCover: null,
    fileLocal: true,
    annotationCount: 0,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    lastOpenedAt: null,
    progressPercent: 0,
    readingStatus: "unread",
    finishedAt: null,
    progress: null,
    progressObservedAt: null,
    progressObservedCounter: null,
    starred: false,
    collectionId: null,
    narrativity: null,
    spoilerSensitive: null,
    rating: null,
    tags: [],
    series: null,
    seriesIndex: null,
    authorSort: null,
    ...patch,
  };
}
