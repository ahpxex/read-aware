import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import type { LibraryBook } from "@/features/library";
import { createBookEnd } from "../lib/book-end";
import { useFinished } from "./useFinished";

/**
 * The page after the open book's last one, and what arriving at it does to the
 * book: it finishes it. Where the last page already counted as the end, that
 * page did (`createProgressPatch`), and a book that is not finished there is
 * one whose reader said so, which stands.
 */
export function useBookEnd(book: LibraryBook | null, onArrive: () => void) {
  const [bookEnd] = useState(createBookEnd);
  const state = useSyncExternalStore(bookEnd.subscribe, bookEnd.state);
  const { finished, declare } = useFinished(book);
  const atEnd = state === "open";

  const arrive = useEffectEvent(() => {
    onArrive();
    if (book && !finished && book.progressPercent < 100) declare(true);
  });
  useEffect(() => {
    if (atEnd) arrive();
  }, [atEnd]);

  return { bookEnd, shown: state !== "away", atEnd, finished, declareFinished: declare };
}
