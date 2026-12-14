import { useCallback, useEffect, useState } from "react";
import { countAllAnnotations } from "../../../domain/annotations";
import { createLogger } from "../../../platform/logger";

/** Note + highlight tallies for a single book. */
export type BookAnnotationCounts = {
  notes: number;
  highlights: number;
  total: number;
};

export type AnnotationCounts = {
  notes: number;
  highlights: number;
  total: number;
  byBook: Map<string, BookAnnotationCounts>;
  isLoading: boolean;
  /** The read failed — the zeros above are absence of data, not data. */
  loadFailed: boolean;
  /** What the failed read threw, for `describeError`; `undefined` otherwise. */
  loadError?: unknown;
  refresh: () => Promise<void>;
};

type Tallies = Pick<AnnotationCounts, "notes" | "highlights" | "total" | "byBook">;

const NO_TALLIES: Tallies = { notes: 0, highlights: 0, total: 0, byBook: new Map() };

/**
 * Library-wide note/highlight counts, loaded once on mount from the store's
 * per-book aggregate (`countAllAnnotations`). It must not read annotation rows:
 * the public `annotations.queries.list()` is bounded to one page of 100 and
 * throws past it, which failed this page for every library over that size.
 * Annotations only change inside the reader, which unmounts the library shell
 * (and this hook with it); returning to the shelf remounts and reloads, so the
 * counts stay fresh without a reactive store. Asks and legacy kinds are not
 * counted.
 */
const log = createLogger("stats");

export function useAnnotationCounts(): AnnotationCounts {
  const [tallies, setTallies] = useState<Tallies>(NO_TALLIES);
  const [isLoading, setIsLoading] = useState(true);
  /** Failed reads must not render as a plausible all-zero stats page. */
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    try {
      const rows = await countAllAnnotations();
      const byBook = new Map<string, BookAnnotationCounts>();
      let notes = 0;
      let highlights = 0;
      for (const row of rows) {
        byBook.set(row.bookId, { notes: row.notes, highlights: row.highlights, total: row.notes + row.highlights });
        notes += row.notes;
        highlights += row.highlights;
      }
      setTallies({ notes, highlights, total: notes + highlights, byBook });
      setFailure(null);
    } catch (error) {
      log.error("counting annotations failed", error);
      setTallies(NO_TALLIES);
      setFailure({ error });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { ...tallies, isLoading, loadFailed: failure !== null, loadError: failure?.error, refresh };
}
