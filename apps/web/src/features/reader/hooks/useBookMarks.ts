import { useCallback, useEffect, useState } from "react";
import { isReaderMark, type Annotation } from "@/features/annotations/lib/annotation-types";
import { listAnnotations } from "@/features/annotations/lib/annotation-db";
import { createLogger } from "@/platform/logger";

const log = createLogger("reader");

/**
 * The marks a READER left in a book — highlights and notes, never `ask`
 * traces.
 *
 * `ask` annotations are the agent runtime's passive record of questions asked
 * in the book's thread (see `ask.recorded` in @read-aware/core). Including them
 * would put the reader's own "look back on this book" prompt into their list of
 * marked passages, and feed it back as a marked passage the next time they
 * asked.
 *
 * `marks` stays `null` until the first load settles, so a caller can tell
 * "not loaded yet" from "nothing marked"; a failed read sets `failed` (with
 * what it threw, for `describeError`) instead of masquerading as an empty list.
 */
export type BookMarks = {
  marks: Annotation[] | null;
  failed: boolean;
  /** What the failed read threw; `undefined` otherwise. */
  error: unknown;
  /** Read the marks again (after a retryable failure). */
  retry: () => void;
};

export function useBookMarks(bookId: string): BookMarks {
  const [marks, setMarks] = useState<Annotation[] | null>(null);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    let cancelled = false;
    setMarks(null);
    setFailure(null);
    void listAnnotations({ bookId })
      .then((list) => {
        if (!cancelled) setMarks(list.filter(isReaderMark));
      })
      .catch((error) => {
        log.error("listing book marks failed", error);
        if (!cancelled) {
          setMarks([]);
          setFailure({ error });
        }
      });
    return () => {
      cancelled = true;
    };
    // `attempt` re-runs the read on retry.
  }, [bookId, attempt]);

  return { marks, failed: failure !== null, error: failure?.error, retry };
}
