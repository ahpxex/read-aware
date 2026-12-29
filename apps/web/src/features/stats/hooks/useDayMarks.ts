import { useCallback, useEffect, useState } from "react";
import type { Annotation } from "@/features/annotations";
import { listMarksMade } from "@/domain/annotations";
import { createLogger } from "@/platform/logger";
import { dateOfKey } from "../lib/reading-record";

const log = createLogger("stats");

export type DayMarks = {
  marks: readonly Annotation[];
  failure: { error: unknown } | null;
  retry: () => void;
};

type Loaded = { day: string; marks: Annotation[]; failure: DayMarks["failure"] };

const NONE: readonly Annotation[] = [];

/** The passages marked on a local day, in the order they were; none while they are read, or without a day. */
export function useDayMarks(day: string | null): DayMarks {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!day) return;
    let current = true;
    const from = dateOfKey(day);
    from.setHours(0, 0, 0, 0);
    const to = new Date(from);
    to.setDate(to.getDate() + 1);
    listMarksMade(from, to).then(
      (marks) => {
        if (current) setLoaded({ day, marks, failure: null });
      },
      (error: unknown) => {
        log.error("reading the marks of a day failed", error);
        if (current) setLoaded({ day, marks: [], failure: { error } });
      },
    );
    return () => {
      current = false;
    };
  }, [day, attempt]);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const shown = loaded?.day === day ? loaded : null;
  return { marks: shown?.marks ?? NONE, failure: shown?.failure ?? null, retry };
}
