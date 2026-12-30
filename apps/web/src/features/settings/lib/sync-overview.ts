/**
 * What the sync page says first: the one moment sync is in, decided from the
 * scheduler's status, the outbox and the per-book backlog. Pure, so every
 * moment can be tested without a scheduler or a store; the words are
 * `sync-overview-text.ts`'s.
 */
import {
  ERR_SYNC_FILE_TOO_LARGE,
  ERR_SYNC_NETWORK,
  ERR_SYNC_QUOTA,
  ERR_SYNC_RATE_LIMITED,
  ERR_SYNC_REQUEST_TOO_LARGE,
  ERR_SYNC_SERVER,
} from "@read-aware/core";
import { describeSyncErrorCode, type ErrorAction } from "@/i18n/describe-error";
import { syncMoving, type SyncBacklog, type SyncBookBacklogRow } from "@/features/sync";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";
import { backlogLimits } from "./sync-backlog";

/** The per-book backlog, by what becomes of each file. */
export type SortedBacklog = {
  /** Files here that go up by themselves. */
  queue: SyncBookBacklogRow[];
  /** Files that wait for something else: room, a smaller file, the device that has them. */
  stuck: SyncBookBacklogRow[];
  /** What the queue still weighs; null when no size is known. */
  queueBytes: number | null;
};

export function sortBacklog(rows: readonly SyncBookBacklogRow[] | null): SortedBacklog {
  const queue: SyncBookBacklogRow[] = [];
  const stuck: SyncBookBacklogRow[] = [];
  for (const row of rows ?? []) (row.localBytes && row.pushState !== "rejected" ? queue : stuck).push(row);
  const sizes = queue.flatMap((row) => (row.byteSize === null ? [] : [row.byteSize]));
  return { queue, stuck, queueBytes: sizes.length > 0 ? sizes.reduce((sum, size) => sum + size, 0) : null };
}

/** When and why an interrupted sync goes on by itself. */
export type SyncResumption = NonNullable<SyncStatusSnapshot["waiting"]>;

export type SyncMoment =
  /** The session ended: this device signs in again first. */
  | { kind: "paused" }
  /** A failure trying again cannot pass. */
  | { kind: "stopped"; code: string | null; reason: string; action: ErrorAction | null }
  /** Something was refused for its size, and everything else keeps syncing. */
  | { kind: "partial"; reason: string; action: ErrorAction | null }
  /** The remote has no room; `blocked` files were refused for it. */
  | { kind: "full"; blocked: number }
  /** A failure that may pass. `reason` is null for one this app does not know. */
  | { kind: "failing"; left: number; reason: string | null; resumes: SyncResumption | null }
  /** Asking a remote that failed before, with no answer yet. */
  | { kind: "connecting" }
  | { kind: "uploading"; left: number; bytes: number | null }
  | { kind: "syncing" }
  /** Files wait for the next sync. */
  | { kind: "queued"; left: number }
  /** What waits could not be counted. */
  | { kind: "uncounted" }
  | { kind: "never" }
  /** Changes, but no book's file, wait for the next sync. */
  | { kind: "unsent"; waiting: SyncBacklog }
  /** Nothing to send; `except` books' files are not synced for a reason of their own. */
  | { kind: "settled"; except: number };

export type SyncOverviewFacts = {
  status: SyncStatusSnapshot;
  backlog: SyncBacklog | null;
  backlogError: unknown;
  bookBacklog: readonly SyncBookBacklogRow[] | null;
  bookBacklogError: unknown;
  /** The account's own numbers say its library space is used up. */
  overLimit: boolean;
};

/** Refusals of one item, which a sync goes on past. */
const TOO_LARGE: readonly (string | null)[] = [ERR_SYNC_FILE_TOO_LARGE, ERR_SYNC_REQUEST_TOO_LARGE];

/** Failures that say no more than that the server did not answer or would not. */
const SERVER_AWAY: readonly (string | null)[] = [ERR_SYNC_NETWORK, ERR_SYNC_SERVER, ERR_SYNC_RATE_LIMITED];

/** A cycle that failed before and has had no answer from the remote yet. */
function unanswered({ lastErrorCode, progress }: SyncStatusSnapshot): boolean {
  return (
    lastErrorCode !== null &&
    (progress === null ||
      (progress.blobKey === null &&
        progress.verified + progress.pulled + progress.received + progress.pushed + progress.blobsDone === 0))
  );
}

/** Null until the backlog is first read: nothing read is not nothing waiting. */
export function syncMoment(facts: SyncOverviewFacts): SyncMoment | null {
  const { status, backlog, bookBacklog } = facts;
  if (status.state === "unauthenticated") return { kind: "paused" };

  const { queue, queueBytes, stuck } = sortBacklog(bookBacklog);
  const left = queue.length;
  const full = facts.overLimit || backlogLimits(bookBacklog).quotaBlocked;
  const blocked = stuck.filter((row) => row.pushState === "rejected").length;
  if (status.state === "error") {
    const failure = describeSyncErrorCode(status.lastErrorCode ?? undefined, status.backend);
    if (failure && !failure.retryable) {
      if (status.lastErrorCode === ERR_SYNC_QUOTA) return { kind: "full", blocked };
      const refusal = { reason: failure.body, action: failure.action ?? null };
      if (!TOO_LARGE.includes(status.lastErrorCode)) return { kind: "stopped", code: status.lastErrorCode, ...refusal };
      // The books it stands for say so themselves.
      return stuck.length > 0 ? { kind: "settled", except: stuck.length } : { kind: "partial", ...refusal };
    }
    const { retryAt, lastErrorCode } = status;
    const resumes =
      retryAt !== null && SERVER_AWAY.includes(lastErrorCode) ? { until: retryAt, code: lastErrorCode } : null;
    return { kind: "failing", left, reason: failure?.body ?? null, resumes };
  }
  const moving = syncMoving(status);
  if (status.waiting && !moving) return { kind: "failing", left, reason: null, resumes: status.waiting };
  if (moving && unanswered(status)) return { kind: "connecting" };

  const uncounted = facts.bookBacklogError !== null || facts.backlogError !== null;
  if (!uncounted && (bookBacklog === null || backlog === null)) return null;
  if (full) return { kind: "full", blocked };
  // The relay takes a long queue in rounds with a moment between them, in
  // which nothing runs and nothing has stopped.
  const nextRound =
    status.backend === "relay" && status.state === "idle" && queue.some(({ pushState }) => pushState !== "failed");
  if (left > 0) return moving || nextRound ? { kind: "uploading", left, bytes: queueBytes } : { kind: "queued", left };
  if (moving) return { kind: "syncing" };
  if (uncounted) return { kind: "uncounted" };
  if (status.lastSyncAt === null) return { kind: "never" };
  if (backlog && backlog.events + backlog.blobs > 0) return { kind: "unsent", waiting: backlog };
  return { kind: "settled", except: stuck.length };
}

/** What the reader can press beside the sentence. */
export type SyncControl = "sync-now" | "try-now" | "busy" | ErrorAction | null;

/**
 * Sync now where a sync can do something; the fix where only a fix can; none
 * while files are on their way by themselves. A full library on the relay
 * leads to the plan, unless the plan that makes room is offered below it.
 */
export function syncControl(
  moment: SyncMoment | null,
  { backend, moving, offered }: { backend: SyncStatusSnapshot["backend"]; moving: boolean; offered: boolean },
): SyncControl {
  switch (moment?.kind) {
    case undefined:
    case "uploading":
      return null;
    case "paused":
      return "open-account";
    case "stopped":
      return moment.action;
    case "partial":
      if (backend === "relay" && moment.action) return moment.action;
      break;
    case "full":
      if (backend === "relay") return offered ? null : "see-plan";
      break;
    case "failing":
      if (!moving && backend === "relay") return "try-now";
      break;
    default:
  }
  return moving ? "busy" : "sync-now";
}

/** The books of this visit to the page: on their way up, and already there. */
export type UploadShelf = { queue: SyncBookBacklogRow[]; sent: SyncBookBacklogRow[] };

export const EMPTY_SHELF: UploadShelf = { queue: [], sent: [] };

/**
 * The shelf after another read of the backlog. A book that leaves the backlog
 * was sent; the others keep their places, so a cover does not wander while the
 * reader looks at it.
 */
export function nextShelf(shelf: UploadShelf, rows: readonly SyncBookBacklogRow[]): UploadShelf {
  const listed = new Set(rows.map((row) => row.bookId));
  const queue = new Map(sortBacklog(rows).queue.map((row) => [row.bookId, row]));
  const known = new Set(shelf.queue.map((row) => row.bookId));
  return {
    sent: [
      ...shelf.sent.filter((row) => !listed.has(row.bookId)),
      ...shelf.queue.filter((row) => !listed.has(row.bookId)),
    ],
    queue: [
      ...shelf.queue.flatMap((row) => queue.get(row.bookId) ?? []),
      ...[...queue.values()].filter((row) => !known.has(row.bookId)),
    ],
  };
}

/** Sent covers kept in sight while more are waiting than fit. */
const SENT_IN_SIGHT = 5;

export type CoversInSight = {
  sent: SyncBookBacklogRow[];
  waiting: SyncBookBacklogRow[];
  /** Waiting books there is no room for; their count takes the last place. */
  more: number;
};

/** Those waiting, the one on its way before the others. */
function movingFirst(queue: SyncBookBacklogRow[], movingId: string | null): SyncBookBacklogRow[] {
  const moving = queue.filter((row) => row.bookId === movingId);
  return moving.length > 0 ? [...moving, ...queue.filter((row) => row.bookId !== movingId)] : queue;
}

/** Which covers fit `room` places: the latest sent, the one on its way, then those waiting. */
export function coversInSight(shelf: UploadShelf, movingId: string | null, room: number): CoversInSight {
  const queue = movingFirst(shelf.queue, movingId);
  const kept = Math.min(shelf.sent.length, Math.max(SENT_IN_SIGHT, room - queue.length));
  const sent = kept > 0 ? shelf.sent.slice(-Math.min(kept, room)) : [];
  const places = room - sent.length;
  if (queue.length <= places) return { sent, waiting: queue, more: 0 };
  const waiting = queue.slice(0, places - 1);
  return { sent, waiting, more: queue.length - waiting.length };
}

/**
 * Every cover, for a grid unfolded when the first `passed` of the sent ones
 * were out of sight already: the covers in sight stay where they were, the
 * rest follow them, and a book sent from then on keeps its place.
 */
export function coversUnfolded(shelf: UploadShelf, movingId: string | null, passed: number): CoversInSight {
  return { sent: shelf.sent.slice(passed), waiting: movingFirst(shelf.queue, movingId), more: 0 };
}
