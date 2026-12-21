/**
 * Resolve a sync blob key (`bookfile:<id>`, `cover:<id>`, or a chosen cover's
 * `cover:<id>:<sha256>`) to its book title for the progress surfaces'
 * "syncing <book>…" line. The title is the shelf's: the library's own
 * projection (`libraryBooksAtom`), which the app keeps loaded and current, so
 * a book the shelf gains (read at last, or arrived through this very sync) is
 * named the moment it is there, and there is no second copy of the shelf to
 * go stale or to remember a failed read.
 */
import { useAtomValue } from "jotai";
import { libraryBooksAtom } from "@/features/library";

export function bookIdFromBlobKey(blobKey: string | null): string | null {
  if (!blobKey) return null;
  if (blobKey.startsWith("bookfile:")) return blobKey.slice("bookfile:".length);
  if (blobKey.startsWith("cover:")) {
    const rest = blobKey.slice("cover:".length);
    // A chosen image is named by its bytes after the book id.
    return /^(.+):[0-9a-f]{64}$/.exec(rest)?.[1] ?? rest;
  }
  return null;
}

/** The title of the book `blobKey` belongs to; null when it names none the shelf holds. */
export function useBlobBookTitle(blobKey: string | null): string | null {
  const books = useAtomValue(libraryBooksAtom);
  const bookId = bookIdFromBlobKey(blobKey);
  if (!bookId) return null;
  return books.find((book) => book.id === bookId)?.title ?? null;
}
