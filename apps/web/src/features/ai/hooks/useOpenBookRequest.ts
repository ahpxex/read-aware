/**
 * Consumes openBookRequestAtom dispatches (chat book card clicks → open the
 * reader). Same pattern as the askAiRequestAtom consumers: track the last
 * handled id in a ref instead of clearing the atom, so re-dispatches always
 * fire and multiple consumers never race a clear.
 *
 * A card shows from its reply's snapshot before the shelf is read, so a click
 * can come first: the request waits until the shelf holds a read of the store
 * (`ready`), then opens the book, or leaves it to the card to say the book is
 * no longer on the shelf.
 */
import { useEffect, useRef } from "react";
import { useAtomValue } from "jotai";
import type { LibraryBook } from "@/features/library/lib/library-types";
import { openBookRequestAtom } from "../state/chat-intent";

export function useOpenBookRequestHandler(
  books: LibraryBook[],
  openBook: (book: LibraryBook) => void,
  currentBookId: string | null,
  ready: boolean,
): void {
  const request = useAtomValue(openBookRequestAtom);
  const handledRef = useRef<string | null>(null);

  useEffect(() => {
    if (!request || handledRef.current === request.id || !ready) return;
    handledRef.current = request.id;
    // Already reading it (a book-thread card for the current book) — nothing to do.
    if (request.bookId === currentBookId) return;
    const book = books.find((candidate) => candidate.id === request.bookId);
    if (book) openBook(book);
  }, [request, books, openBook, currentBookId, ready]);
}
