import {
  accrueReadingSession,
  noteReadingPosition,
  listPendingReadingSessions,
  flushReadingSessions,
  closeReadingSessionsForBackup,
} from "@/platform/reading-session";
import { createLogger } from "@/platform/logger";
import { ReadingTraceCoordinator, type TraceStore } from "./reading-trace";

const log = createLogger("reading-session");
/** Where the reader's sessions are written: the device's reading-session store. */
export const readingTraceStore: TraceStore = {
  accrue: accrueReadingSession,
  position: noteReadingPosition,
  pending: listPendingReadingSessions,
  flush: flushReadingSessions,
  report: (error) => log.error("reading trace persistence failed; close must not claim durability", error),
};
export const readingTraces = new ReadingTraceCoordinator(readingTraceStore);

/** Close portable facts on their owning device and keep this reader's later
 * observations behind the backup until all its physical work has finished. */
export function withReadingBackup<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return readingTraces.withWritesPaused(async () => {
    await closeReadingSessionsForBackup();
    signal?.throwIfAborted();
    return operation();
  }, signal);
}
