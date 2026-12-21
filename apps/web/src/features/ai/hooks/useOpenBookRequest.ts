/**
 * Consumes openBookRequestAtom dispatches (chat book card clicks → open the
 * reader). Same pattern as the askAiRequestAtom consumers: track the last
 * handled id in a ref instead of clearing the atom, so re-dispatches always
 * fire and multiple consumers never race a clear.
 *
 * A card shows from its reply's snapshot before the shelf is read, so a click
 * can come first: the request waits until the shelf holds a read of the store
 * (`ready`), then opens the book, or leaves it to the card to say the book is
 * no longer on the shelf. A shelf that could not be read says so.
 */
import { useEffect, useRef } from "react";
import { useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import type { LibraryBook } from "@/features/library/lib/library-types";
import { createLogger } from "@/platform/logger";
import { openBookRequestAtom } from "../state/chat-intent";

const log = createLogger("chat-book-card");

export function useOpenBookRequestHandler({
  books,
  openBook,
  currentBookId,
  ready,
  loadFailure,
}: {
  books: LibraryBook[];
  openBook: (book: LibraryBook) => void;
  currentBookId: string | null;
  /** The shelf holds a read of the store. */
  ready: boolean;
  /** Why the shelf could not be read, while no read has succeeded since. */
  loadFailure: { error: unknown } | null;
}): void {
  const request = useAtomValue(openBookRequestAtom);
  const handledRef = useRef<string | null>(null);
  const { toast } = useToast();
  const { t } = useTranslation("ai");

  useEffect(() => {
    if (!request || handledRef.current === request.id) return;
    if (!ready) {
      // A shelf that could not be read cannot find the book: the click says
      // so instead of doing nothing. One still being read waits for it.
      if (!loadFailure) return;
      handledRef.current = request.id;
      log.warn("a chat book card was clicked on a shelf that could not be read", loadFailure.error);
      toast({
        variant: "destructive",
        title: t("chat.references.openBookFailed"),
        description: describeError(loadFailure.error).body,
      });
      return;
    }
    handledRef.current = request.id;
    // Already reading it (a book-thread card for the current book) — nothing to do.
    if (request.bookId === currentBookId) return;
    const book = books.find((candidate) => candidate.id === request.bookId);
    if (book) openBook(book);
  }, [request, books, openBook, currentBookId, ready, loadFailure, toast, t]);
}
