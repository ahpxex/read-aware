import { normalizeReadingTimeQuery, type ReadingTimeQuery, type ReadingTimeSnapshot } from "@read-aware/core";
import { invoke } from "../platform/ipc";

export function queryReadingTime(query: ReadingTimeQuery = {}): Promise<ReadingTimeSnapshot> {
  return invoke("reading_time_snapshot", { query: normalizeReadingTimeQuery(query) });
}
