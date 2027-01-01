import type { Highlight } from "@/features/annotations";
import type { BookFormat } from "@/features/library/lib/library-types";
import type { Book, BookFile } from "@foliate/book";
import type { BookArchive } from "@foliate/book-loader";
import type { PalmRecords } from "@foliate/mobi";
import type { BookTextRange } from "@read-aware/core";

/** Minimal Blob/File surface consumed by foliate's format sniffers and parsers. */
export type BookFileSource = BookFile;
/** The file behind a container the shell opened, for a book that turns out to be something else; null once it is gone. */
type OpenedFromFile = { wholeFile?: () => Promise<BookFileSource | null> };
/** A ZIP container (EPUB, CBZ) the native shell reads where it is stored; see `platform/book-archive.ts`. */
export type BookArchiveSource = BookArchive & OpenedFromFile;
/** A Palm database (MOBI, AZW3) the native shell reads where it is stored; see `platform/palm-records.ts`. */
export type PalmRecordsSource = PalmRecords & OpenedFromFile;
/** What a stored book is parsed from: its file, or the container the shell opened for it. */
export type StoredBookSource = BookFileSource | BookArchiveSource | PalmRecordsSource;

/** A passage targeted by a selection, stored annotation or guided-reading action. */
export type ActionTarget = {
  text: string;
  cfiRange: string | null;
  chapterHref: string | null;
  /** Only present when captured from a versioned source, never re-stamped from legacy CFI. */
  range?: BookTextRange | null;
};

export type VirtualBookRef = {
  pluginId: string;
  providerId: string;
  key: string;
};

/**
 * A book ready to be opened by an engine: parsed, its navigation usable, its
 * content version known. What the library's prepared content is to the
 * reader, stated here so this module depends on no other feature.
 */
export type PreparedBook = {
  book: Book;
  contentVersion: string;
  /** The plugin provider a virtual book's content came from. */
  provider?: object | null;
};

/**
 * A book being opened in the reader. Its content is prepared outside the
 * reader's components (see the library's book-content-source) and started the
 * moment the book was chosen, so the reader mounts and builds its engine
 * while the book is found and parsed, not before. The reading session that
 * made this object holds the lease on that content for as long as it is the
 * book in the reader; an engine re-opened for another layout reuses it.
 */
export type LoadedBook = {
  fileName: string;
  format: BookFormat;
  /** Rejects when the book could not be prepared; the reading session reports that and unmounts the reader. */
  content: Promise<PreparedBook>;
  /** Set for a plugin-provided book. */
  virtual?: VirtualBookRef;
  /** Explicit reload resets file/unknown positions; virtual source-proven unchanged sections can retain a location. */
  resetPosition?: boolean;
};

/** A flattened table-of-contents entry backing the chapter list. */
export type TocEntry = {
  id: string;
  href: string;
  label: string;
  depth: number;
  spineIndex: number;
  /** Position in the book as a 0..1 fraction, filled after href resolution. */
  fraction?: number;
};

/**
 * Transient viewport snapshot sampled from foliate's relocate event. This is
 * live reading context for the agent, not durable reading progress.
 */
export type ReadingCursor = {
  anchor?: string;
  /** Locations of every source document on screen, when a continuous page shows more than one. */
  viewportAnchors?: string[];
  chapter?: string;
  chapterTitle?: string;
  bookProgress?: number;
  chapterProgress?: number;
  location?: { current: number; total: number };
  visibleText?: string;
};

/** A nested navigation item as produced by a book's table of contents. */
export type TocNavItem = {
  id?: string | number;
  href?: string | null;
  label?: string;
  subitems?: TocNavItem[] | null;
};

export type MarkStyle = NonNullable<Highlight["style"]>;

/** What a press asks of a passage's mark. Only what it names changes: the rest is the mark's own, or a new mark's defaults. */
export type MarkChange = { style?: MarkStyle; color?: Highlight["color"] };
