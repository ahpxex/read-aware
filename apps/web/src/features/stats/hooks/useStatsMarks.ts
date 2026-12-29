import { useCallback, useEffect, useState } from "react";
import type { Annotation } from "@/features/annotations";
import { listMarksMade, marksMadeSpan, observeMarksInvalidation } from "@/domain/annotations";
import { createLogger } from "@/platform/logger";
import { boundsOf, dayOfMark } from "../lib/diary";
import type { MarkedSpan } from "../lib/reading-record";

const log = createLogger("stats");

export type StatsMarks = {
  /** The days of the reader's earliest and latest highlight or note, null before there is one; undefined until they are read. */
  span: MarkedSpan | null | undefined;
  /** What was marked in the month shown, in the order it was; null until it is read. */
  marks: readonly Annotation[] | null;
  failure: { error: unknown } | null;
  retry: () => void;
};

type Loaded = {
  month: string | null;
  span: MarkedSpan | null | undefined;
  marks: Annotation[] | null;
  failure: StatsMarks["failure"];
};

const NOTHING_YET: Loaded = { month: null, span: undefined, marks: null, failure: null };

/**
 * What the stats page shows of the reader's highlights and notes: the days
 * they span, and those of the month shown. Read again when they change, by the
 * reader, by a plugin or by a sync; one read at a time (`observeMarksInvalidation`).
 */
export function useStatsMarks(month: string | null): StatsMarks {
  const [loaded, setLoaded] = useState<Loaded>(NOTHING_YET);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    const stop = observeMarksInvalidation(async () => {
      try {
        const { from, to } = boundsOf(month ?? "1970-01");
        const [made, marks] = await Promise.all([marksMadeSpan(), month ? listMarksMade(from, to) : []]);
        const span = made && {
          first: dayOfMark({ createdAt: made.first }),
          last: dayOfMark({ createdAt: made.last }),
        };
        if (current) setLoaded({ month, span, marks, failure: null });
      } catch (error) {
        log.error("reading the marks of a month failed", error);
        // The month is told without them, and says so.
        if (current) setLoaded(({ span = null }) => ({ month, span, marks: [], failure: { error } }));
      }
    });
    return () => {
      current = false;
      stop();
    };
  }, [month, attempt]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const { span, failure } = loaded;
  return { span, marks: loaded.month === month ? loaded.marks : null, failure, retry };
}
