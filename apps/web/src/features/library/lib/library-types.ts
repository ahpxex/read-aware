import type { BookFormat, ReadingModeResume } from "@read-aware/core";

export type { BookFormat };

/**
 * A user-picked source. Desktop keeps the native path so Rust can copy it
 * directly; mobile/web retain a File because content URIs and input elements
 * do not expose a durable filesystem path to the frontend.
 */
export type BookImportSource =
  | { kind: "native-resource"; resourceId: string; name: string; size: number; type: string }
  | {
      kind: "native-path";
      path: string;
      name: string;
      size: number;
      externalOpenEpoch?: string;
      /** Folder imports: the picked folder's name and the path below it (`Books/Sci-fi/Dune.epub`). */
      sourcePath?: string;
    }
  | { kind: "file"; file: File; sourcePath?: string };

export type ReadingStatus = "unread" | "reading" | "finished";

/**
 * The cover verdict, projected from `book.coverExtracted`:
 * - `unchecked` — no device has decided yet (the engine job will)
 * - `ready`     — a `cover:` blob exists (here or on the relay)
 * - `none`      — the book was inspected and carries no cover
 */
export type CoverStatus = "unchecked" | "ready" | "none";

/**
 * Reading position for any format. Reflowable books (EPUB/MOBI/AZW3/FB2) carry a
 * CFI anchor; fixed-layout books (PDF) leave `cfi` null and rely on the location
 * index. `currentLocation`/`totalLocations` drive the "page/loc X of N" readout.
 */
export type ReaderProgress = {
  currentLocation: number;
  totalLocations: number;
  progressPercent: number;
  cfi: string | null;
  href: string | null;
  /** Where a text-unit reading mode rested when this position was observed
   *  (null: no resting unit; absent: recorded before positions carried it).
   *  It travels with the position, so the mode resumes wherever the reader
   *  resumes — including on another device. */
  readingMode?: ReadingModeResume | null;
};

export type BookProgress = ReaderProgress | null;

/** Where a book's shown cover comes from, and whether its bytes are here. */
export type ShownCover = {
  source: "user" | "file" | `plugin:${string}`;
  key: string;
  /** Whether its bytes are on this device. */
  local: boolean;
  /** Content hash: busts the image cache when the cover changes. */
  version: string | null;
};

/** The `books` projection row as Rust serves it (no derived fields). */
export interface LibraryBookRow {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  fileName: string;
  mimeType: string;
  fileSize: number;
  /** Folder-relative origin of a folder import; null/absent otherwise. */
  sourcePath?: string | null;
  /**
   * Whether title/author still wait on the reading engine: `deferred` until
   * `book.metadataSettled`, null for a book imported before this was recorded
   * (its catch-up keeps the file-name heuristic).
   */
  metadataStatus?: "deferred" | "settled" | null;
  /** The FILE's cover verdict (`book.coverExtracted`); what shows is `shownCover`. */
  coverStatus: CoverStatus;
  /** Blob key of the file's cover (`cover:<id>`) when `coverStatus` is `ready`. */
  coverBlobKey: string | null;
  /** Whether the file's cover bytes are on this device (false = still on the relay). */
  coverLocal: boolean;
  /** Content hash of the file's local cover bytes. */
  coverVersion: string | null;
  /**
   * The cover the shelf paints: the reader's own (`book.coverChosen`), the
   * file's, or a metadata provider's; null when there is none.
   */
  shownCover?: ShownCover | null;
  /**
   * Whether the book's own file is on this device. A book synced in from another
   * device is on the shelf, cover included, before (or without) its bytes; it opens
   * only if they can still be fetched. Always false for a virtual book.
   */
  fileLocal: boolean;
  /** How many highlights, notes and questions the book carries. */
  annotationCount: number;
  createdAt: string;
  updatedAt: string;
  lastOpenedAt: string | null;
  progressPercent: number;
  readingStatus: ReadingStatus;
  /**
   * When the book was finished; null while it is not, and for a book finished
   * before the log on this device begins. Absent on fixtures.
   */
  finishedAt?: string | null;
  progress: BookProgress;
  /**
   * The clock `progress` was observed at (`progress.observedAt` of
   * `book.sessionRecorded`): the wall part of a hybrid logical clock reading,
   * null for a position never observed. The projection keeps the last
   * observed position across devices by this clock; an open reader compares
   * it with its own to tell a newer place from another device from its own
   * position coming back. Absent on fixtures.
   */
  progressObservedAt?: number | null;
  /** That reading's counter (`progress.observedCounter`); null when it carried none. */
  progressObservedCounter?: number | null;
  /** Pinned to the front of the shelf. Absent on legacy records (treated false). */
  starred?: boolean;
  /** The collection this book belongs to, or null/absent when ungrouped. */
  collectionId?: string | null;
  /**
   * Narrativity classification (book.narrativityClassified projection):
   * narrative books use people/events digests, expository books concepts.
   * Spoiler sensitivity is independent. Absent/null = not yet classified.
   */
  narrativity?: "narrative" | "expository" | null;
  spoilerSensitive?: boolean | null;
  /** The user's own rating, 0.5 to 5 stars (`book.rated`); null = unrated. */
  rating?: number | null;
  /** The book's tags by display name (`book.tagsChanged`). */
  tags?: string[];
  /** Resolved `series` / `seriesIndex` (docs/features/book-metadata.md). */
  series?: string | null;
  seriesIndex?: number | null;
  /** The effective author sort name (docs/features/book-metadata.md, 排序名); null = order by the author line. */
  authorSort?: string | null;
}

/**
 * A shelf book: the projection row plus the one derived field every surface
 * paints — the cover URL (`rablob://…`, resolved by the shell straight from
 * the blob store; null until the bytes are here). Stories and fixtures set
 * `coverUrl` directly.
 */
export interface LibraryBook extends LibraryBookRow {
  coverUrl: string | null;
}

/**
 * User-editable bibliographic fields, for correcting metadata that auto-detection
 * got wrong or couldn't read. Only existing `LibraryBook` fields — no schema change.
 */
export type BookMetadataPatch = {
  title?: string;
  author?: string;
};

/** A user-defined collection (single-membership folder) of books. */
export interface Collection {
  id: string;
  name: string;
  createdAt: string;
  /** When the collection itself was last opened; null until it is. */
  lastOpenedAt: string | null;
}

/** One item on the shelf: a book, or a collection standing among the books. */
export type ShelfEntry =
  { kind: "book"; book: LibraryBook } | { kind: "collection"; collection: Collection; members: LibraryBook[] };

export type ShelfSection = {
  /** Which of its grouping's groups it is; empty for the flat shelf's one section. */
  id: string;
  /** Its heading; empty for the flat shelf's one section. */
  label: string;
  entries: ShelfEntry[];
};
