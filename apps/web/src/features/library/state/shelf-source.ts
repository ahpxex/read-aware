/**
 * The books and collections a page shows, and what can be done with them. The
 * app provides it once, around every page: the library page and a plugin's page
 * that holds the same parts work on the same books.
 */
import { createContext, useContext } from "react";
import type { BookMetadataPatch, Collection, LibraryBook } from "../lib/library-types";

export type ShelfSource = {
  isReady: boolean;
  /** The store could not be read and nothing has been read since: shown in the shelf's place. */
  loadFailure?: { error: unknown } | null;
  /** Read the store again after a failed load. */
  onRetryLoad?: () => void;
  books: LibraryBook[];
  /** Prepared imports whose files are not durable yet. */
  pendingBooks?: LibraryBook[];
  collections: Collection[];
  /** Book currently being opened (spinner feedback on its cover). */
  openingBookId?: string | null;
  /** Files currently in the import pipeline; also keeps an empty shelf out of its empty state. */
  importingCount?: number;
  onImport: () => void;
  onOpenBook: (book: LibraryBook) => void;
  onRemoveBook: (book: LibraryBook) => void;
  onToggleStar: (book: LibraryBook) => void;
  onUpdateBookMetadata: (book: LibraryBook, patch: BookMetadataPatch) => void;
  onBulkRemove: (ids: string[]) => void;
  onCreateCollection: (name: string) => Promise<Collection | null>;
  onRenameCollection: (id: string, name: string) => void;
  /** The reader opened a collection on the shelf (recorded; the view itself opens here). */
  onOpenCollection: (id: string) => void;
  onDeleteCollection: (id: string) => void;
  onSetBooksCollection: (ids: string[], collectionId: string | null) => void;
};

export const ShelfSourceContext = createContext<ShelfSource | null>(null);

export function useShelfSource(): ShelfSource {
  const source = useContext(ShelfSourceContext);
  if (!source) throw new Error("The shelf's parts need a ShelfSourceContext around them");
  return source;
}
