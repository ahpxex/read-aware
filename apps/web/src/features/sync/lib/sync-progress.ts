/**
 * Pure derivations over the sync status snapshot, shared by the header
 * indicator and the settings detail so both surfaces agree on what "63%"
 * means.
 */
import type { SyncCycleProgress } from "@/platform/sync/sync-engine";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";

/**
 * Whether something is moving now. A run that waits for its server is still
 * "syncing", but until it goes on nothing moves, unless a book is fetched to
 * be read meanwhile.
 */
export const syncMoving = (status: SyncStatusSnapshot): boolean =>
  status.state === "syncing" && (status.waiting === null || status.progress !== null);

/**
 * A long queue goes up in batches, with the changes in between. While files
 * are still to go, what counts is how far the files are: the short phases
 * between two batches neither restart the count nor the bar.
 */
const betweenFiles = (progress: SyncCycleProgress): boolean =>
  progress.phase !== "blobs" && progress.blobsDone > 0 && progress.blobsDone < progress.blobsTotal;

/**
 * Completion fraction of the running cycle, or null when it cannot be known
 * honestly: no cycle running, or the pull phase (the relay never announces
 * how much remains, so a pull renders indeterminate rather than invented).
 */
export function syncCycleFraction(status: SyncStatusSnapshot): number | null {
  const { progress, cycleTotals } = status;
  if (!progress || status.state !== "syncing") return null;
  if (betweenFiles(progress)) return progress.blobsDone / progress.blobsTotal;
  if (progress.phase === "push") {
    if (!cycleTotals || cycleTotals.events <= 0) return null;
    return Math.min(1, progress.pushed / cycleTotals.events);
  }
  if (progress.phase === "backfill") {
    // The frontier is a known finish line: cursor over frontier is honest.
    if (progress.backfillFrontier <= 0) return null;
    return Math.min(1, progress.backfillCursor / progress.backfillFrontier);
  }
  if (progress.phase === "blobs") {
    // A blob in flight contributes its part fraction, so one big chunked book
    // moves the bar per part instead of freezing until the whole file lands.
    const inFlight =
      progress.blobKey !== null && progress.blobPartsTotal > 0 ? progress.blobPartsDone / progress.blobPartsTotal : 0;
    if (progress.blobsTotal > 0) {
      return Math.min(1, (progress.blobsDone + inFlight) / progress.blobsTotal);
    }
    // No cycle denominator (a lazy download outside a cycle): the part
    // counters alone are still an honest fraction of the one blob moving.
    return progress.blobPartsTotal > 0 ? Math.min(1, inFlight) : null;
  }
  return null;
}

/**
 * What the running cycle is doing, in the few words the header chip has:
 * a file upload counted through the queue, a file coming down, or
 * plain syncing. Null when no cycle runs.
 *
 * Uploads are counted only while there is a queue (`blobsTotal`), and the
 * count names the file in flight, so it holds steady between two files
 * instead of dropping back to "syncing". A download is a single lazy fetch
 * (opening a book, filling in a cover), which may run beside an upload whose
 * counters it shares, so it is never counted.
 */
export type SyncActivity =
  { kind: "syncing" } | { kind: "uploading"; current: number; total: number } | { kind: "downloading" };

export function syncActivity(status: SyncStatusSnapshot): SyncActivity | null {
  if (status.state !== "syncing") return null;
  const { progress } = status;
  if (!progress || (progress.phase !== "blobs" && !betweenFiles(progress))) return { kind: "syncing" };
  if (progress.blobDirection === "down") return { kind: "downloading" };
  if (progress.blobsTotal > 0) {
    return {
      kind: "uploading",
      current: Math.min(progress.blobsDone + 1, progress.blobsTotal),
      total: progress.blobsTotal,
    };
  }
  return { kind: "syncing" };
}
