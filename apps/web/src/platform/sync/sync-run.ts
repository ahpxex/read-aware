/**
 * The rounds of one sync, taken together.
 *
 * A cycle uploads a bounded batch of files, so other devices' changes and
 * this device's events get in between the files of a long queue. The queue
 * itself is the outbox, and one sync works through all of it: round after
 * round while a round leaves files behind it. What the reader sees is the
 * whole: the 37th file of 212, everything that was moved, and a file that was
 * refused three rounds ago.
 *
 * A server that stops answering partway (a request limit, a busy or
 * unreachable server) interrupts the queue, it does not end it: the run waits,
 * longer each time, and goes on. It gives up when a whole series of waits
 * brought nothing across, and it does not wait at all before anything has
 * worked: that failure is for the reader to see (specs/sync/transport-run.qnt).
 *
 * Pure bookkeeping: the scheduler owns the timers, the status and the cycles.
 */
import { ERR_SYNC_FILE_TOO_LARGE, ERR_SYNC_NETWORK, ERR_SYNC_RATE_LIMITED, ERR_SYNC_SERVER } from "@read-aware/core";
import type { SyncCycleOutcome, SyncCycleProgress } from "./sync-engine";

/**
 * How long a run waits before it asks a server again that refused, by how
 * often it was refused since something last got across. Transports report no
 * Retry-After. Together they outlast the longest request window known of a
 * WebDAV provider: half an hour.
 */
export const RUN_WAITS_MS: readonly number[] = [60_000, 2 * 60_000, 4 * 60_000, 8 * 60_000, 16 * 60_000];

/** What follows a round: another at once, another after a wait, or nothing. */
export type RunStep = "again" | "done" | { waitMs: number };

/** What the rounds of a run moved. `pulled` counts what other devices wrote. */
export type RunTotals = { pulled: number; pushed: number; blobs: number; backfilled: number };

/** Failures that say "not now" about a server, not "no" about the request. */
const PASSING_FAILURES: ReadonlySet<string> = new Set([ERR_SYNC_RATE_LIMITED, ERR_SYNC_SERVER, ERR_SYNC_NETWORK]);

/** A cycle left work behind it that its bounds, not a failure, held back. */
export const owesMore = (outcome: SyncCycleOutcome): boolean => outcome.moreBlobs || outcome.backfillRemaining > 0;

/** Files a round is through with: sent, or refused for good. */
const filesFinished = (progress: SyncCycleProgress): number => progress.blobsDone - progress.blobsFailed;

export class SyncRun {
  /** Files the rounds before this one are through with. */
  private filesBefore = 0;
  /** The running round's own counters, as the engine last reported them. */
  private round: SyncCycleProgress | null = null;
  private moved: RunTotals = { pulled: 0, pushed: 0, blobs: 0, backfilled: 0 };
  private fileTooLarge = false;
  private advanced = false;
  private waits = 0;

  /**
   * The round's counters as the surfaces show them: files counted through the
   * whole queue. `queued` is what the outbox held when the round began, null
   * when it could not be read.
   */
  show(progress: SyncCycleProgress, queued: number | null): SyncCycleProgress {
    this.round = progress;
    return {
      ...progress,
      blobsDone: this.filesBefore + filesFinished(progress),
      // Files whose status was unknown join the queue while the round runs.
      blobsTotal: this.filesBefore + Math.max(queued ?? 0, progress.blobsTotal),
    };
  }

  get totals(): RunTotals {
    return { ...this.moved };
  }

  /**
   * The refusal to tell once the run is over. A full server is reported by
   * every round while files wait for room, so the last round knows; a file
   * the server finds too large is refused once and then left alone.
   */
  uploadErrorCode(outcome: SyncCycleOutcome): string | null {
    return outcome.uploadErrorCode ?? (this.fileTooLarge ? ERR_SYNC_FILE_TOO_LARGE : null);
  }

  /** A round ended without a failure of its own. */
  ended(outcome: SyncCycleOutcome): RunStep {
    this.moved.pulled += outcome.received;
    this.moved.pushed += outcome.pushed;
    this.moved.blobs += outcome.blobs;
    this.moved.backfilled += outcome.backfilled;
    if (outcome.uploadErrorCode === ERR_SYNC_FILE_TOO_LARGE) this.fileTooLarge = true;
    const { pulled, pushed, blobs, verified, backfilled, moreBlobs } = outcome;
    const advanced = moreBlobs || pulled + pushed + blobs + verified + backfilled > 0;
    this.closeRound(advanced);
    if (advanced && owesMore(outcome)) return "again";
    // Single files the server would not take for now went back in the queue.
    return outcome.blobsFailed > 0 ? this.wait() : "done";
  }

  /** A round failed with `code` (`classifySyncError`); what it moved is kept. */
  failed(code: string | null): RunStep {
    const round = this.round;
    if (round) {
      this.moved.pulled += round.received;
      this.moved.pushed += round.pushed;
      this.moved.blobs += round.blobsUploaded;
      this.moved.backfilled += round.backfilled;
    }
    const advanced =
      round !== null &&
      round.pulled + round.pushed + round.verified + round.backfilled + Math.max(0, filesFinished(round)) > 0;
    this.closeRound(advanced);
    return code !== null && PASSING_FAILURES.has(code) ? this.wait() : "done";
  }

  private closeRound(advanced: boolean): void {
    if (this.round) this.filesBefore += Math.max(0, filesFinished(this.round));
    this.round = null;
    if (!advanced) return;
    this.advanced = true;
    this.waits = 0;
  }

  private wait(): RunStep {
    if (!this.advanced || this.waits >= RUN_WAITS_MS.length) return "done";
    const waitMs = RUN_WAITS_MS[this.waits];
    this.waits += 1;
    return { waitMs };
  }
}
