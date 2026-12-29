/**
 * The words for a running sync, shared by every surface that narrates one —
 * the header chip and its popover, and the Status row in Data & Sync or a
 * transport's plugin page — so they never describe the same moment two ways.
 * What to say is decided in `sync-progress.ts`; this only phrases it.
 */
import type { TFunction } from "i18next";
import { ERR_SYNC_NETWORK } from "@read-aware/core";
import { formatTime } from "@/i18n";
import type { SyncCycleProgress } from "@/platform/sync/sync-engine";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";
import type { SyncActivity } from "./sync-progress";

type T = TFunction<"settings">;

/** The header chip's label. */
export function syncActivityText(t: T, activity: SyncActivity): string {
  switch (activity.kind) {
    case "uploading":
      return t("dataSync.indicator.uploading", { current: activity.current, total: activity.total });
    case "downloading":
      return t("dataSync.indicator.downloading");
    case "syncing":
      return t("dataSync.syncStatus.syncing");
  }
}

/** The phase the cycle is in, with its live count. */
export function syncPhaseText(t: T, progress: SyncCycleProgress): string {
  switch (progress.phase) {
    case "bootstrap":
      return t("dataSync.progress.bootstrap");
    case "pull":
      return t("dataSync.progress.pulling", { count: progress.pulled });
    case "verify":
      return t("dataSync.progress.verifying", { count: progress.verified });
    case "push":
      return t("dataSync.progress.pushing", { count: progress.pushed });
    case "backfill":
      return t("dataSync.progress.backfill", { done: progress.backfillCursor, total: progress.backfillFrontier });
    case "checkpoint":
      return t("dataSync.progress.checkpoint");
    case "blobs":
      return t("dataSync.progress.blobs", { done: progress.blobsDone, total: progress.blobsTotal });
  }
}

/**
 * What waits to be sent, each count in its own plural form ("1 change,
 * 3 files"): a sentence holding two counts is built from counted phrases.
 */
export function pendingText(t: T, backlog: { events: number; blobs: number }): string {
  return t("dataSync.progress.pending", {
    changes: t("dataSync.counts.changes", { count: backlog.events }),
    files: t("dataSync.counts.files", { count: backlog.blobs }),
  });
}

/** Why an interrupted run stands still, and when it goes on by itself. */
export function waitingText(t: T, waiting: NonNullable<SyncStatusSnapshot["waiting"]>): string {
  const time = formatTime(waiting.until);
  if (waiting.code === null) return t("dataSync.syncStatus.waitingFiles", { time });
  return t(
    waiting.code === ERR_SYNC_NETWORK ? "dataSync.syncStatus.waitingNetwork" : "dataSync.syncStatus.waitingServer",
    { time },
  );
}

/** What the last cycle moved, each count in its own plural form. */
export function lastCycleText(t: T, cycle: { pulled: number; pushed: number; blobs: number }): string {
  return t("dataSync.progress.lastCycle", {
    received: t("dataSync.counts.received", { count: cycle.pulled }),
    sent: t("dataSync.counts.sent", { count: cycle.pushed }),
    files: t("dataSync.counts.files", { count: cycle.blobs }),
  });
}

/** How much of the history is still to fill in. */
export function backfillRemainingText(t: T, remaining: number): string {
  return t("dataSync.progress.backfillRemaining", { count: remaining });
}

/**
 * Which book is moving right now, with part progress for a chunked file.
 * Null when nothing is moving or its title did not resolve: a raw blob key is
 * never shown in its place.
 */
export function movingBookText(t: T, progress: SyncCycleProgress | null, title: string | null): string | null {
  if (!progress?.blobKey || !title) return null;
  const down = progress.blobDirection === "down";
  if (progress.blobPartsTotal > 0) {
    return t(down ? "dataSync.progress.bookDownParts" : "dataSync.progress.bookUpParts", {
      title,
      done: progress.blobPartsDone,
      total: progress.blobPartsTotal,
    });
  }
  return t(down ? "dataSync.progress.bookDown" : "dataSync.progress.bookUp", { title });
}
