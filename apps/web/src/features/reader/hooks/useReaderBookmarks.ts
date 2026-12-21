import { useCallback, useEffect, useState } from "react";
import type { Bookmark } from "@read-aware/core";
import { listBookmarks, observeBookmarkInvalidation } from "@/domain/bookmarks";
import { createLogger } from "@/platform/logger";

const log = createLogger("reader-bookmarks");

export type ReaderBookmarksState = {
  bookmarks: Bookmark[] | null;
  /** The latest read failed; `bookmarks` keeps what an earlier read found, if anything. */
  failed: boolean;
  /** What the failed read threw, for `describeError`; `undefined` otherwise. */
  error: unknown;
  /** Read the list again (after a retryable failure). */
  retry: () => void;
};

type Loaded = { bookId: string; bookmarks: Bookmark[] | null; failure: { error: unknown } | null };

/**
 * The open book's bookmarks, live: local writes, the agent's and ones synced
 * from another device all re-read the list. `bookmarks` stays null until the
 * first read settles; a failed read sets `failed` (with what it threw) rather
 * than showing none, and `retry` reads again without waiting for the next change.
 */
export function useReaderBookmarks(bookId: string): ReaderBookmarksState {
  const [state, setState] = useState<Loaded>({ bookId, bookmarks: null, failure: null });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  useEffect(() => {
    const lifetime = new AbortController();
    const stop = observeBookmarkInvalidation(async () => {
      try {
        const bookmarks = await listBookmarks(bookId);
        if (!lifetime.signal.aborted) setState({ bookId, bookmarks, failure: null });
      } catch (error) {
        log.error("listing bookmarks failed", error);
        if (!lifetime.signal.aborted)
          setState((previous) => ({
            bookId,
            bookmarks: previous.bookId === bookId ? previous.bookmarks : null,
            failure: { error },
          }));
      }
    }, lifetime.signal);
    return () => {
      lifetime.abort();
      stop();
    };
    // `attempt` re-reads on retry.
  }, [bookId, attempt]);
  const current = state.bookId === bookId ? state : null;
  return {
    bookmarks: current?.bookmarks ?? null,
    failed: !!current?.failure,
    error: current?.failure?.error,
    retry,
  };
}
