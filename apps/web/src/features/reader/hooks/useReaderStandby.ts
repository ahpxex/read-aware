import { useEffect, useRef, useState } from "react";
import type { LibraryBook } from "@/features/library";
import { standbyCandidate } from "../lib/standby-candidate";

/** How long the shelf may stay busy before the standing book is made ready anyway. */
const STANDBY_IDLE_TIMEOUT_MS = 6000;
/**
 * How long a book stands by. Someone who has left it for this long is done
 * reading for now, and an app left on its shelf for the day gives back the
 * document, its layout and the drawn page: over 100 MB for a scan. Opening the
 * book then takes a tenth of a second more.
 */
const STANDBY_KEPT_MS = 5 * 60_000;

/**
 * While the shelf is showing and the reader holds no book, make the likeliest
 * next one ready in it (see `standbyCandidate` and the reading session's
 * `standbyBook`). The work waits for the main thread to go idle: it is as
 * much as opening the book, and the shelf it runs behind must stay smooth.
 *
 * It stands by for `STANDBY_KEPT_MS`; after that the reader stays empty until
 * a book has been read again.
 *
 * A book the reader holds that the library no longer has is let go
 * (`release`): one removed on another device and closed without keeping it,
 * or removed while it stood by.
 */
export function useReaderStandby({
  enabled,
  holding,
  books,
  standbyBook,
  release,
}: {
  /** The library is loaded, the shelf is showing and nothing is being read or changing hands. */
  enabled: boolean;
  /** The book the reader already holds, if any. */
  holding: string | null;
  books: readonly LibraryBook[];
  standbyBook: (book: LibraryBook) => void;
  /** Let go of the book the reader holds. */
  release: (bookId: string) => void;
}): void {
  const tried = useRef(new Set<string>());
  const latest = useRef({ books, standbyBook });
  useEffect(() => {
    latest.current = { books, standbyBook };
  });
  const gone = enabled && holding !== null && !books.some((book) => book.id === holding);
  useEffect(() => {
    if (gone && holding) release(holding);
  }, [gone, holding, release]);
  // Let go of after standing by unused: nothing is made ready again until a book was read.
  const [expired, setExpired] = useState(false);
  if (expired && !enabled) setExpired(false);
  useEffect(() => {
    if (!enabled || !holding) return;
    const timer = window.setTimeout(() => {
      setExpired(true);
      release(holding);
    }, STANDBY_KEPT_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, holding, release]);
  const wanted = enabled && !holding && !expired;
  useEffect(() => {
    if (!wanted) return;
    const start = () => {
      const candidate = standbyCandidate(latest.current.books, tried.current);
      if (!candidate) return;
      tried.current.add(candidate.id);
      latest.current.standbyBook(candidate);
    };
    // WKWebView has no requestIdleCallback: a pause after the shelf settles stands in for it.
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(start, { timeout: STANDBY_IDLE_TIMEOUT_MS });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(start, 1500);
    return () => window.clearTimeout(timer);
  }, [wanted]);
}
