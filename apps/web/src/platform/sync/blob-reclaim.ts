/**
 * Relay-space reclamation (docs/architecture/sync-engine.md): a blob no live
 * projection names any more — a removed book's file and covers, a replaced
 * cover image, a removed font — leaves the relay, so removing books frees the
 * account's quota.
 *
 * The relay stores ciphertext under opaque keys and cannot tell which keys the
 * library still uses, so the decision is the client's, made from its
 * event-derived projections:
 *
 *  - The native store queues a key when this device tombstones it (the book,
 *    cover or font release) and, at delete time, drops any key a projection
 *    names again or that is live here again.
 *  - A delete runs only from a view that has seen every event the relay
 *    holds: this cycle pushed nothing, nothing pushable waits in the outbox,
 *    no backfill is open, and the request carries the pull cursor — the relay
 *    refuses (409) when its mailbox is past it.
 *  - Every delete enters the relay's deletion feed. Each device reads it and
 *    re-verifies any deleted key it still names and holds bytes for, so a
 *    concurrent re-import elsewhere (the same `userfont:<sha256>`, a cover
 *    chosen again) puts the bytes back instead of losing them.
 *
 * Reclamation is housekeeping: a failure is logged and retried next cycle,
 * never the cycle's error.
 */
import { createLogger } from "../logger";

// The ports reclamation needs, declared here rather than borrowed from the
// engine: the engine runs reclamation, so its store and relay types extend
// these, and nothing here depends back on it.

/** The device's reclamation ledger (crates/store blob_reclaim.rs). */
export type BlobReclaimLedger = {
  /** Keys this device released that no projection names any more (keys named
   *  again, or live here again, leave the queue as a side effect). */
  releasedBlobs(limit: number): Promise<string[]>;
  markBlobsReleased(keys: string[]): Promise<void>;
  blobDeletionsCursor(): Promise<number>;
  /** The relay deleted these keys: rows this device still names and holds
   *  go back to verification; others forget the relay copy. With `missed`,
   *  the feed dropped deletions this device had not read, and every key it
   *  believes the relay holds is treated so. The feed's cursor moves to
   *  `cursor` in the same step: a download landing in between would otherwise
   *  take a deleted file for one the relay holds
   *  (specs/sync/device-blobs.qnt). Returns how many were put back to
   *  verification. */
  applyBlobDeletions(keys: string[], missed: boolean, cursor: number): Promise<number>;
};

/** What a delete decision reads from the rest of the local store. */
export type BlobReclaimStore = BlobReclaimLedger & {
  /** Pushable events; any at all means the relay has not seen everything. */
  outboxEvents(limit: number): Promise<readonly unknown[]>;
  /** Non-null while older log entries are still being backfilled. */
  backfillStatus(): Promise<unknown>;
  /** The pull cursor: the mailbox position this device's view includes. */
  eventsCursor(): Promise<number>;
};

/** The relay's deletion endpoints; a relay without them is never asked to
 *  delete. */
export type BlobReclaimRelay = {
  /** With `frontierSeq`, refused (409) while the mailbox holds events past it. */
  deleteBlob?(key: string, options?: { frontierSeq?: number }): Promise<void>;
  /** The relay's deletion feed: keys deleted after `after`, in delete order. */
  blobDeletionsAfter?(after: number, limit: number): Promise<{ keys: string[]; next: number; prunedThrough?: number }>;
};

const log = createLogger("sync");

/** Deletion-feed keys read per page. */
const FEED_PAGE = 500;
/** Released keys deleted per cycle — each is one relay request. */
const DELETE_BATCH = 64;

export type BlobReclaimOutcome = {
  /** Keys this device deleted from the relay this cycle. */
  deleted: number;
  /** Deleted keys this device still names, put back to verification. */
  reverified: number;
};

function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}

/**
 * Read the relay's deletion feed past this device's cursor. False when the
 * relay predates the feed — and with it the guarantee every delete relies on,
 * so such a relay is never asked to delete.
 */
async function followDeletionFeed(
  store: BlobReclaimStore,
  relay: BlobReclaimRelay,
  outcome: BlobReclaimOutcome,
): Promise<boolean> {
  if (!relay.blobDeletionsAfter) return false;
  let after = await store.blobDeletionsCursor();
  for (;;) {
    let page: { keys: string[]; next: number; prunedThrough?: number };
    try {
      page = await relay.blobDeletionsAfter(after, FEED_PAGE);
    } catch (error) {
      if (statusOf(error) === 404) return false;
      throw error;
    }
    // The feed is capped and dropped rows past our cursor: any key we
    // believe the relay holds may be gone, so all of them are asked again.
    const prunedThrough = page.prunedThrough ?? 0;
    const missed = prunedThrough > after;
    if (missed) log.warn("the relay's deletion feed was pruned past this device; re-verifying its blobs");
    const next = Math.max(page.next, prunedThrough);
    if (page.keys.length > 0 || next !== after)
      outcome.reverified += await store.applyBlobDeletions(page.keys, missed, next);
    after = next;
    if (page.keys.length < FEED_PAGE) return true;
  }
}

/** Whether every event this device can push is out and its log is whole —
 *  with this cycle's pull, the only view a delete may be decided from. */
async function viewIsSettled(store: BlobReclaimStore): Promise<boolean> {
  if ((await store.outboxEvents(1)).length > 0) return false;
  return (await store.backfillStatus()) === null;
}

export async function reclaimRelayBlobs(
  store: BlobReclaimStore,
  relay: BlobReclaimRelay,
  options: { pushedThisCycle: number },
): Promise<BlobReclaimOutcome> {
  const outcome: BlobReclaimOutcome = { deleted: 0, reverified: 0 };
  if (!relay.deleteBlob) return outcome;
  try {
    if (!(await followDeletionFeed(store, relay, outcome))) return outcome;
    // Our own append moved the mailbox past the cursor; the doorbell's next
    // cycle pulls it back and reclaims then.
    if (options.pushedThisCycle > 0) return outcome;
    const keys = await store.releasedBlobs(DELETE_BATCH);
    if (keys.length === 0 || !(await viewIsSettled(store))) return outcome;
    const frontierSeq = await store.eventsCursor();
    const deleted: string[] = [];
    try {
      for (const key of keys) {
        try {
          await relay.deleteBlob(key, { frontierSeq });
          deleted.push(key);
        } catch (error) {
          const status = statusOf(error);
          // Another device appended after our pull: decide again from the
          // next cycle's view, which will have pulled it.
          if (status === 409) {
            log.info("relay space reclamation waits for the next pull");
            break;
          }
          // A key the relay's shape refuses can never have been uploaded:
          // there is nothing to reclaim, so it leaves the queue.
          if (status === 400) {
            log.warn(`the relay refused to delete ${key}; it cannot hold such a key`, error);
            deleted.push(key);
            continue;
          }
          throw error;
        }
      }
    } finally {
      if (deleted.length > 0) await store.markBlobsReleased(deleted);
    }
    outcome.deleted = deleted.length;
    if (deleted.length > 0) log.info(`deleted ${deleted.length} unreferenced blob(s) from the relay`);
  } catch (error) {
    // Held keys stay queued and are tried again next cycle.
    log.warn("relay space reclamation failed; it will be retried", error);
  }
  return outcome;
}
