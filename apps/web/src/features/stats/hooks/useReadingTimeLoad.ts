import { useCallback } from "react";
import { useAtomValue } from "jotai";
import { readingStatsLoadFailureAtom, reloadReadingStats } from "@/state/ui";

export type ReadingTimeLoad = {
  /** The reading time could not be read and has not been since; null once it was. */
  failure: { error: unknown } | null;
  /** Read it from the store again. */
  retry: () => void;
};

/** Whether the app holds the reader's reading time, and the retry when it does not. */
export function useReadingTimeLoad(): ReadingTimeLoad {
  const failure = useAtomValue(readingStatsLoadFailureAtom);
  // reloadReadingStats records its own failure (and logs it); it never rejects.
  const retry = useCallback(() => void reloadReadingStats(), []);
  return { failure, retry };
}
