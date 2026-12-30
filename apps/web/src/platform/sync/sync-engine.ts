/**
 * The sync engine: push the event outbox, pull the relay feed, move blobs —
 * as pure orchestration over injected ports. No timers, no `invoke`, no
 * `fetch` in here: `sync-store.ts` binds the local side to Tauri IPC,
 * `relay-client.ts` binds the remote side to HTTP, and the scheduler owns
 * cadence. That split is what lets the whole engine run under bun:test with
 * two fake devices talking through an in-memory relay.
 *
 * Merge pipeline (docs/architecture/sync-engine.md): pull page → observe every HLC stamp
 * (clock first — an event must never be applied by a clock that hasn't seen
 * its stamp) → decrypt → `apply_remote_events` (skips the outbox; replays when
 * events land behind the frontier) → advance the cursor. A multi-page backlog
 * behind the frontier switches to stage-then-finalize so the whole pull costs
 * one replay instead of one per page (§11 攒页重放). Push and pull never
 * conflict-resolve anything: projections are a pure function of the log.
 *
 * Around that core, one cycle also (docs/architecture/sync-engine.md):
 *  - bootstraps an EMPTY device from the account's published checkpoint
 *    instead of replaying the whole mailbox, then backfills the pre-frontier
 *    log in bounded slices at the end of every cycle;
 *  - VERIFIES `unverified` bookkeeping (a re-login, an account switch, a
 *    bookkeeping migration) by asking the relay which ids / blobs it holds —
 *    never by re-uploading;
 *  - cuts local checkpoints on cadence, and publishes one when this device's
 *    log is mailbox-exact and the account's snapshot is stale;
 *  - deletes relay blobs this device released and nothing names any more,
 *    and re-verifies keys other devices deleted (blob-reclaim.ts).
 */
import {
  ERR_SYNC_CHECKPOINT_MISMATCH,
  ERR_SYNC_CHECKPOINT_PRECONDITION,
  ERR_SYNC_FILE_TOO_LARGE,
  ERR_SYNC_NO_LOCAL_BYTES,
  AppError,
  ERR_SYNC_QUOTA,
  ERR_SYNC_RATE_LIMITED,
  ERR_SYNC_RECORD_QUOTA,
  ERR_SYNC_REJECTED,
  ERR_SYNC_UNAUTHORIZED,
  errorCode,
  SYNC_MAX_EVENT_BODY_BYTES,
  SYNC_MAX_EVENT_BYTES,
  type HlcStamp,
  type PublishSnapshotBody,
  type SnapshotMeta,
} from "@read-aware/core";
import type { DesktopBlobDownloadBasis } from "../blob-store";
import { createLogger } from "../logger";
import { type BlobReclaimLedger, type BlobReclaimRelay, reclaimRelayBlobs } from "./blob-reclaim";
import {
  BLOB_CHUNK_BYTES,
  blobContentDigest,
  blobUploadId,
  decodeBlobHead,
  decodeEventBody,
  encodeEventBody,
  eventBodyBlobKey,
  openBlob,
  openBlobPart,
  openEventEnvelope,
  sealBlob,
  sealBlobPart,
  sealEvent,
  sealEventReference,
  type PlainEvent,
  type SealedEvent,
} from "../sync-envelope";

export type MergeReport = {
  appended: number;
  applied: number;
  replayed: boolean;
  /** A replay was needed but the log is still backfilling — deferred. */
  deferred?: boolean;
};

export type SyncOutboxCounts = {
  events: number;
  blobs: number;
  unverifiedEvents: number;
  unverifiedBlobs: number;
};

/** A projection checkpoint as the store registers it (storage/checkpoints.rs). */
export type CheckpointInfo = {
  id: number;
  blobKey: string;
  schemaVersion: number;
  hlc: HlcStamp;
  remoteSeq: number | null;
  eventCount: number;
  byteSize: number;
  origin: "local" | "publish" | "bootstrap";
  published: boolean;
  createdAt: string;
};

export type BackfillStatus = { frontierSeq: number; cursor: number; complete: boolean };
export type BackfillReport = {
  appended: number;
  cursor: number;
  complete: boolean;
  replayed: boolean;
};

/** How many times one download follows a blob to a newer version committed
 *  while it read (each follow restarts on the version the relay names). */
const MAX_VERSION_FOLLOWS = 3;
/** Sealed-envelope overhead per object: version byte + 24-byte nonce + 16-byte tag. */
const SEAL_OVERHEAD = 41;
/** Ids per `/v1/events/have` request (the relay caps at 2,000). */
const HAVE_BATCH = 1_000;
/** Blobs verified (HEAD) per verify pass — each is one cheap request. */
const HEAD_BATCH = 64;
/** Pre-frontier pages backfilled per cycle; the scheduler reruns soon while
 *  any remain, so a large mailbox streams in without blocking the cycle. */
const BACKFILL_PAGES_PER_CYCLE = 5;
/** Publish a checkpoint once the account's is this many events behind. */
const PUBLISH_EVERY_EVENTS = 5_000;
/** ...or when none exists and the mailbox holds at least this many. */
const PUBLISH_MIN_EVENTS = 200;
/** Attempts are throttled per process: preconditions (unconfirmed events)
 *  can persist for a while and must not spam a cut per cycle. */
const PUBLISH_RETRY_MS = 30 * 60_000;
/** How often a backend that cannot report the account's room (a plugin
 *  transport: WebDAV answers 507 when its disk is full) is asked again, with
 *  one quota-refused file, whether it has room now. Per process: a restart
 *  asks at once. */
const QUOTA_PROBE_MS = 30 * 60_000;

const log = createLogger("sync");

/**
 * Codes a backend may throw to say "this blob will never be accepted" — the
 * transport-side (coded) counterpart of the relay's refusals of the file
 * itself. Anything else coded or uncoded is treated as transient and retried.
 */
const PERMANENT_BLOB_CODES: ReadonlySet<string> = new Set([
  ERR_SYNC_QUOTA,
  ERR_SYNC_RECORD_QUOTA,
  ERR_SYNC_FILE_TOO_LARGE,
  ERR_SYNC_REJECTED,
]);

/** Codes that say the account is out of room (file storage or reading data),
 *  as opposed to one upload being too large. */
const isAccountCapacity = (code: string | undefined) => code === ERR_SYNC_QUOTA || code === ERR_SYNC_RECORD_QUOTA;

/**
 * HTTP statuses that refuse the REQUEST as such: the bytes are too large
 * (413) or the request is malformed (400, 415, 422). Sending the same blob
 * again cannot change the answer. Every other 4xx is about the moment or the
 * account — 401/403 the session, 408 a timeout, 409/425 a race, 429 the
 * account's request budget — and the blob stays queued.
 */
const PERMANENT_BLOB_STATUSES: ReadonlySet<number> = new Set([400, 413, 415, 422]);

/** Relay codes under a permanent status that still describe a passing state. */
const TRANSIENT_RELAY_CODES: ReadonlySet<string> = new Set(["relay/blob-parts-missing"]);

/**
 * The relay is refusing the ACCOUNT or the session, not this object: a 401
 * (the session is gone), 403, or 429 (the per-account request budget, with
 * its Retry-After). Every later request this pass would get the same answer,
 * so the pass stops and the cycle fails with it — the scheduler turns a 401
 * into the signed-out state and a 429 into a retry at the relay's time. The
 * object in hand stays queued.
 */
function isAccountRefusal(error: unknown): boolean {
  const status = (error as { status?: number }).status;
  if (status === 401 || status === 403 || status === 429) return true;
  const code = errorCode(error);
  return code === ERR_SYNC_UNAUTHORIZED || code === ERR_SYNC_RATE_LIMITED;
}

/**
 * The relay predates an endpoint: `/v1/events/have` and `/v1/snapshots`
 * answer 404 ("no such route"), blob HEAD answers 405. The engine then takes
 * the path it took before those endpoints existed (pessimistic verification,
 * no bootstrap, no publish) instead of failing the cycle — a client may ship
 * ahead of its relay, and a self-hosted relay may lag for a long time.
 */
function isUnsupportedByRelay(error: unknown, expected: 404 | 405): boolean {
  const status = (error as { status?: number }).status;
  return status === expected;
}

/** A refusal the outbox must not retry: the relay refusing the blob itself
 *  (too large, malformed, out of room), or a permanent `sync/*` code from a
 *  plugin transport. Quota refusals are re-queued once the account has room. */
function isPermanentBlobRefusal(error: unknown): boolean {
  const code = errorCode(error);
  if (code !== undefined && PERMANENT_BLOB_CODES.has(code)) return true;
  const relayCode = (error as { relayCode?: string }).relayCode;
  if (relayCode !== undefined && TRANSIENT_RELAY_CODES.has(relayCode)) return false;
  const status = (error as { status?: number }).status;
  return typeof status === "number" && PERMANENT_BLOB_STATUSES.has(status);
}

/**
 * The relay refused a push batch because of what one or more of its RECORDS
 * are (malformed to it, over its size limit) rather than because of the
 * account, the session or the moment. Another split of the batch can land
 * everything but the refused records. A full event quota (413
 * relay/event-quota-exceeded) is the account's and refuses every split.
 */
function isRecordRefusal(error: unknown): boolean {
  if (errorCode(error) === ERR_SYNC_REJECTED) return true;
  const status = (error as { status?: number }).status;
  if (status === 400) return true;
  if (status !== 413) return false;
  const relayCode = (error as { relayCode?: string }).relayCode;
  if (relayCode !== undefined) return relayCode === "relay/event-too-large" || relayCode === "relay/batch-too-large";
  // A relay that predates codes: only its quota wording names the account.
  const message = error instanceof Error ? error.message : String(error);
  return !/quota/i.test(message);
}

/** HLC order (wall, counter, device) — the outbox's order. */
function stampAfter(a: HlcStamp, b: HlcStamp): boolean {
  if (a.wallMs !== b.wallMs) return a.wallMs > b.wallMs;
  if (a.counter !== b.counter) return a.counter > b.counter;
  return a.deviceId > b.deviceId;
}

/**
 * Stable code for a blob refusal — this is what lands in
 * `blob_sync_state.last_error` (and thus the per-book backlog UI), so the
 * settings panel can render localized, actionable copy. The backend's raw
 * wording goes to the log at the catch site, never into the row.
 */
function classifyBlobRejection(error: unknown): string {
  const code = errorCode(error);
  if (code !== undefined && PERMANENT_BLOB_CODES.has(code)) return code;
  const status = (error as { status?: number }).status;
  const message = error instanceof Error ? error.message : String(error);
  if (status === 413) {
    // Coded relay refusals already returned above (RelayError maps the
    // relay's stable code). An uncoded 413 comes from a relay that predates
    // codes, and its wording is then the one thing that tells quota from size.
    return /account blob quota/i.test(message) ? ERR_SYNC_QUOTA : ERR_SYNC_FILE_TOO_LARGE;
  }
  return ERR_SYNC_REJECTED;
}

/**
 * The bytes an answer from the relay is about. The reader can replace a file
 * while its old bytes travel, and what the relay says of those (stored,
 * refused, held) is not recorded for the new ones, which would then never be
 * sent (specs/sync/device-blobs.qnt).
 */
export type BlobVersion = { key: string; sha256: string | null };

/** What the store had heard of the relay's copies before it asked for one;
 *  only the store that made it looks inside. */
export type BlobDownloadBasis = DesktopBlobDownloadBasis;

/** The local (SQLite-over-IPC) side the engine drives, including the
 *  relay-space reclamation ledger (blob-reclaim.ts). */
export type SyncLocalStore = BlobReclaimLedger & {
  /** Pushable events in HLC order; with `after`, only those stamped after
   *  it — the push pass pages with it, so an event that stays queued (the
   *  relay refused it) never hides the ones behind it. */
  outboxEvents(limit: number, after?: HlcStamp): Promise<PlainEvent[]>;
  markEventsPushed(assigned: Array<[string, number]>): Promise<void>;
  markEventsFailed(ids: string[], error: string): Promise<void>;
  /** `seqs[i]` is `events[i]`'s relay seq when the feed provides them: the
   *  store settles push bookkeeping from them (a pulled id is a held id). */
  applyRemote(events: PlainEvent[], seqs?: number[]): Promise<MergeReport>;
  /** Append pulled events to the log WITHOUT applying — the batched half of a
   *  large backlog merge; `finalizeStaged` replays once for all of them. */
  stageRemote(events: PlainEvent[], seqs?: number[]): Promise<number>;
  /** Replay everything staged (no-op when nothing is). Safe to call anytime. */
  finalizeStaged(): Promise<void>;
  outboxCounts(): Promise<SyncOutboxCounts>;
  // ── Verification (the `unverified` bookkeeping state) ──
  unverifiedEvents(limit: number): Promise<string[]>;
  resolveEvents(known: Array<[string, number]>, missing: string[]): Promise<void>;
  /** A backend that cannot answer by id: everything unverified owes a push. */
  assumeEventsMissing(): Promise<number>;
  unverifiedBlobs(limit: number): Promise<Array<BlobVersion & { byteSize: number | null }>>;
  /** `present` settles only blobs that still hold the bytes named. */
  resolveBlobs(present: BlobVersion[], absent: string[]): Promise<void>;
  assumeBlobsMissing(): Promise<number>;
  // ── Checkpoints (storage/checkpoints.rs) ──
  schemaVersion(): Promise<number>;
  /** Cut a local checkpoint if enough happened since the last; prune old ones. */
  maintainCheckpoint(): Promise<CheckpointInfo | null>;
  /** Cut a mailbox-exact checkpoint to upload; throws a precondition code when
   *  the log is not exact right now. */
  preparePublishCheckpoint(): Promise<CheckpointInfo>;
  markCheckpointPublished(id: number): Promise<void>;
  /** Adopt a downloaded `snapshot:` blob as this (empty) device's projections. */
  restoreBootstrapCheckpoint(blobKey: string): Promise<CheckpointInfo>;
  backfillStatus(): Promise<BackfillStatus | null>;
  backfillEvents(events: PlainEvent[], seqs: number[]): Promise<BackfillReport>;
  /** Re-evaluate completeness from the cursors (the pull ran past the frontier). */
  settleBackfill(): Promise<BackfillStatus | null>;
  deviceId(): Promise<string>;
  eventsCursor(): Promise<number>;
  setEventsCursor(cursor: number, hlc: HlcStamp | null): Promise<void>;
  outboxBlobs(limit: number): Promise<BlobVersion[]>;
  // The three marks leave a blob alone that holds other bytes by now.
  markBlobsPushed(blobs: BlobVersion[]): Promise<void>;
  /** Transient failure (network, 5xx): stays in the outbox for retry. */
  markBlobsFailed(blobs: BlobVersion[], error: string): Promise<void>;
  /** Permanent refusal (size cap, malformed, quota, missing bytes): leaves the outbox. */
  markBlobsRejected(blobs: BlobVersion[], error: string): Promise<void>;
  /** Blobs refused for lack of ROOM (`rejected` + `sync/quota`), outbox
   *  order, local bytes only — candidates for another try once the account
   *  has headroom. */
  quotaRejectedBlobs(): Promise<Array<{ key: string; byteSize: number | null }>>;
  /** Back into the outbox as `pending` (a refusal that no longer applies). */
  requeueBlobs(keys: string[]): Promise<void>;
  /** Size and content digest of a local blob; null without local bytes. The
   *  digest lets an upload notice the file changing under it. */
  blobInfo(key: string): Promise<{ byteSize: number; sha256: string | null } | null>;
  /** `length` bytes of a local blob from `offset` — uploads read one part at
   *  a time, so a large book never has to fit in memory. With `sha256`, bytes
   *  of that content only: none once the blob holds another. */
  readBlobRange(key: string, offset: number, length: number, sha256: string | null): Promise<Uint8Array>;
  /** Read before the relay is asked for a blob, and handed to the download. */
  blobDownloadBasis(): Promise<BlobDownloadBasis>;
  /** Resumable landing for a download. Opened parts go to disk as
   *  they arrive; `nextPart` is how many an earlier attempt already landed
   *  for the same part count and `version` (the relay's name for the version
   *  the parts come from; null when it names none), so a failure part-way
   *  resumes there and never continues another version. Nothing is visible
   *  as a local blob until `commit`. */
  openBlobDownload(
    key: string,
    partCount: number,
    version: string | null,
    basis: BlobDownloadBasis,
  ): Promise<BlobDownload>;
  touch(kind: "push" | "pull"): Promise<void>;
};

export type BlobDownload = {
  nextPart: number;
  /** Land part `index` (already opened and verified); parts arrive in order. */
  appendPart(index: number, bytes: Uint8Array): Promise<void>;
  /** Register the complete file as bytes the relay holds. False, and nothing
   *  stored, when the bytes are no longer missing: the reader has chosen
   *  others, or removed what named them. */
  commit(): Promise<boolean>;
};

/** Where an upload reads its plaintext from. */
type UploadSource = {
  size: number;
  /** The plaintext's content digest. It names a chunked upload
   *  (`blobUploadId`), so an interrupted one can resume; null: it cannot. */
  digest: string | null;
  /** Bytes of the content `digest` names; throws once another took its place. */
  read(offset: number, length: number): Promise<Uint8Array>;
  /** Throws when the content no longer has `size` and `digest`. Checked
   *  before each part is staged and before the commit, so that an outdated
   *  file is not sent to its end. */
  unchanged?(): Promise<void>;
};

const memorySource = (bytes: Uint8Array): UploadSource => ({
  size: bytes.length,
  digest: blobContentDigest(bytes),
  read: async (offset, length) => bytes.subarray(offset, offset + length),
});

/** The remote side — the relay's mailbox and shelf, with its optional
 *  deletion endpoints (blob-reclaim.ts). */
export type SyncRelayApi = BlobReclaimRelay & {
  pushEvents(events: SealedEvent[]): Promise<Record<string, number>>;
  /** `seqs` (parallel to `events`) when the backend numbers events — the
   *  first-party relay does; a plugin transport's journal positions are not
   *  mailbox seqs and stay absent. */
  pullEvents(
    after: number,
    limit: number,
  ): Promise<{
    events: SealedEvent[];
    next: number;
    seqs?: number[];
    /** More follows `next` although the page is short: a backend that bounds
     *  what one page costs it ends the page early, so a pull that fails later
     *  keeps what the earlier pages brought. Absent: a short page is the end. */
    more?: boolean;
  }>;
  putBlob(key: string, bytes: Uint8Array): Promise<void>;
  getBlob(key: string): Promise<Uint8Array | null>;
  /** The main object with the version a chunked blob's descriptor names
   *  (null: the backend names none). Part reads pinned to that version get
   *  its parts or a 404, never a newer version's. Absent: reads are unpinned. */
  getBlobVersioned?(key: string): Promise<{ bytes: Uint8Array; version: string | null } | null>;
  /** Chunked transport (sync-envelope v2) for blobs over one request's worth.
   *  `upload` (`blobUploadId`) tags the parts of one upload and makes the
   *  commit refuse a run with a part of another; a backend that cannot
   *  resume ignores it. */
  putBlobPart(key: string, index: number, parts: number, bytes: Uint8Array, upload?: string): Promise<void>;
  commitBlob(key: string, parts: number, upload?: string): Promise<void>;
  /** `version` pins the read to what `getBlobVersioned` reported. */
  getBlobPart(key: string, index: number, version?: string): Promise<Uint8Array>;
  /** How many of `upload`'s parts, from part 0, the backend already holds —
   *  where an interrupted upload resumes. Absent, or null from a relay that
   *  cannot tell, means the upload starts from part 0. */
  stagedBlobParts?(key: string, parts: number, upload: string): Promise<number | null>;
  // ── Optional: verification and checkpoints. A backend without them gets
  //    the pessimistic path (unverified → pending; no bootstrap/publish). ──
  /** Which of `ids` the mailbox holds, with their seqs. */
  haveEvents?(ids: string[]): Promise<Record<string, number>>;
  /** Sealed bytes + part count held for `key`; null when absent. */
  headBlob?(key: string): Promise<{ bytes: number; parts: number } | null>;
  latestSnapshot?(schemaVersion: number): Promise<SnapshotMeta | null>;
  publishSnapshot?(meta: PublishSnapshotBody): Promise<"published" | "conflict">;
  /** Blob bytes used against the account's cap (null = unmetered). Without
   *  it a quota refusal stays final until the next account adoption. */
  blobQuota?(): Promise<{ usedBytes: number; maxBytes: number | null }>;
};

/**
 * Live counters for the cycle in flight — what the sync indicator and the
 * Data & Sync panel narrate. Counts are cumulative within one `syncOnce`;
 * from the engine, `blobsDone` counts attempts and `blobsTotal` is this PASS's
 * queue (at most `blobBatchSize`). The scheduler, which knows the backlog and
 * the passes before, shows both over the whole queue (`SyncRun.show`).
 */
export type SyncCycleProgress = {
  /** A refused upload need not stop the rest of the cycle. */
  uploadErrorCode?: typeof ERR_SYNC_QUOTA | typeof ERR_SYNC_RECORD_QUOTA | typeof ERR_SYNC_FILE_TOO_LARGE;
  phase: "bootstrap" | "pull" | "verify" | "push" | "blobs" | "backfill" | "checkpoint";
  pulled: number;
  /** Of the `pulled` events, those another device wrote. */
  received: number;
  pushed: number;
  /** Bookkeeping rows settled by the verify phase this cycle. */
  verified: number;
  /** Pre-frontier events backfilled this cycle, and the finish line. */
  backfilled: number;
  backfillFrontier: number;
  backfillCursor: number;
  blobsDone: number;
  blobsTotal: number;
  /** Of the `blobsDone` attempted: files that got across, and files that
   *  failed for now and are back in the queue. The rest were refused. */
  blobsUploaded: number;
  blobsFailed: number;
  /** The blob moving right now (null between blobs) and which way it goes —
   *  the UI resolves `bookfile:<id>` to a title for "syncing <book>…". */
  blobKey: string | null;
  blobDirection: "up" | "down" | null;
  /** Part counters for the blob in flight; 0/0 for a single-request blob. */
  blobPartsDone: number;
  blobPartsTotal: number;
};

export type SyncEngineOptions = {
  store: SyncLocalStore;
  relay: SyncRelayApi;
  /** The E2E master key; null = not connected, every operation refuses. */
  masterKey: () => Uint8Array | null;
  /** The HLC receive rule (platform/domain-events.observeRemoteHlcStamps). */
  observe: (stamps: HlcStamp[]) => void;
  /** Called after every page/batch/blob with the cycle's running counters. */
  onProgress?: (progress: SyncCycleProgress) => void;
  /**
   * Called when other devices' changes reach this device's log during a cycle
   * (a pulled page, a restored checkpoint), as each lands. The cycle may fail
   * afterwards, so its outcome cannot be what tells the views to re-read.
   */
  onRemoteLanded?: () => void;
  /** Events per push batch / pull page. */
  batchSize?: number;
  /** The largest event record sent as is (tests shrink it; production
   *  default SYNC_MAX_EVENT_BYTES, the relay's limit). */
  maxEventBytes?: number;
  /** Blobs attempted per blob pass. */
  blobBatchSize?: number;
  /** Plaintext bytes per sealed part (tests shrink it; production default
   *  BLOB_CHUNK_BYTES). Blobs at or under one chunk ride the v1 single PUT. */
  blobChunkBytes?: number;
  /** When to publish a checkpoint (tests shrink these; see the constants). */
  checkpointPublish?: { minEvents?: number; everyEvents?: number; retryMs?: number };
  /** The clock the per-process throttles read (tests simulate time). */
  now?: () => number;
};

/** Every counter at zero: a cycle about to begin. */
export const freshProgress = (): SyncCycleProgress => ({
  phase: "verify",
  pulled: 0,
  received: 0,
  pushed: 0,
  verified: 0,
  backfilled: 0,
  backfillFrontier: 0,
  backfillCursor: 0,
  blobsDone: 0,
  blobsTotal: 0,
  blobsUploaded: 0,
  blobsFailed: 0,
  blobKey: null,
  blobDirection: null,
  blobPartsDone: 0,
  blobPartsTotal: 0,
});

export type SyncCycleOutcome = {
  uploadErrorCode?: SyncCycleProgress["uploadErrorCode"];
  pushed: number;
  /** Events the pull merged, this device's own coming back among them. */
  pulled: number;
  /** Of those, the ones other devices wrote: what this device received. */
  received: number;
  blobs: number;
  verified: number;
  backfilled: number;
  /** Pre-frontier events still to backfill (0 = the log is complete). */
  backfillRemaining: number;
  /** The file pass took a full batch and got through files of it: more are
   *  likely queued behind it (a pass is bounded by `blobBatchSize`). */
  moreBlobs: boolean;
  /** Files of the pass that failed for now and are back in the queue. */
  blobsFailed: number;
  bootstrapped: boolean;
};

export type SyncEngine = {
  /** Drain the event outbox. Returns how many events the relay accepted. */
  pushOnce(): Promise<number>;
  /** Pull and merge everything after the cursor. Returns events merged. */
  pullOnce(): Promise<number>;
  /** Settle `unverified` bookkeeping against the relay. Returns rows settled. */
  verifyOnce(): Promise<number>;
  /** Upload pending blobs. Returns how many landed; failures are marked, not thrown. */
  syncBlobsOnce(): Promise<number>;
  /** Restore the account's published checkpoint onto a device whose cursor
   *  is at zero and whose log holds nothing but unconfirmed local writes;
   *  "skipped" when there is nothing to restore from, the device has
   *  confirmed history, or the backend has no snapshots. */
  bootstrapOnce(): Promise<"restored" | "skipped">;
  /** Backfill up to `maxPages` pre-frontier pages. Returns events appended. */
  backfillOnce(maxPages?: number): Promise<{ appended: number; remaining: number }>;
  /** Cut/prune local checkpoints; publish one when the account's is stale
   *  (skipped, unthrottled, in a cycle that pushed — the cursor lags). */
  checkpointOnce(options?: { pushedThisCycle?: number }): Promise<{ cut: boolean; published: boolean }>;
  /** One full cycle: verify → bootstrap (if fresh) → blobs → push → pull →
   *  backfill slice → checkpoints → relay-space reclamation. An upload failure
   *  other than a signed-out or throttled account still lets the pull run; the
   *  cycle then fails with it. */
  syncOnce(): Promise<SyncCycleOutcome>;
  /** Lazy download: fetch, decrypt, store locally, mark synced.
   *  "absent" = the relay has no such blob; errors throw. */
  fetchBlob(key: string): Promise<"fetched" | "absent">;
  /** Whether the backend holds each blob, without downloading any. "unsupported"
   *  = this backend cannot answer short of a download; errors throw. */
  hasBlobs(keys: readonly string[]): Promise<Record<string, boolean> | "unsupported">;
};

const maxStamp = (stamps: HlcStamp[]): HlcStamp | null => {
  let best: HlcStamp | null = null;
  for (const s of stamps) {
    if (
      !best ||
      s.wallMs > best.wallMs ||
      (s.wallMs === best.wallMs &&
        (s.counter > best.counter || (s.counter === best.counter && s.deviceId > best.deviceId)))
    ) {
      best = s;
    }
  }
  return best;
};

export function createSyncEngine(options: SyncEngineOptions): SyncEngine {
  const { store, relay, observe } = options;
  const batchSize = options.batchSize ?? 200;
  const maxEventBytes = options.maxEventBytes ?? SYNC_MAX_EVENT_BYTES;
  const blobBatchSize = options.blobBatchSize ?? 8;
  const blobChunkBytes = options.blobChunkBytes ?? BLOB_CHUNK_BYTES;
  const publishMinEvents = options.checkpointPublish?.minEvents ?? PUBLISH_MIN_EVENTS;
  const publishEveryEvents = options.checkpointPublish?.everyEvents ?? PUBLISH_EVERY_EVENTS;
  const publishRetryMs = options.checkpointPublish?.retryMs ?? PUBLISH_RETRY_MS;
  const clock = options.now ?? Date.now;

  function requireKey(): Uint8Array {
    const key = options.masterKey();
    if (!key) throw new Error("sync: no master key — connect an account first");
    return key;
  }

  // Cycle-scoped counters; `syncOnce` zeroes them, each step patches and
  // emits a copy. Standalone pull/push calls report too — their consumer is
  // the same status snapshot.
  let progress: SyncCycleProgress = freshProgress();
  function report(patch: Partial<SyncCycleProgress>): void {
    progress = { ...progress, ...patch };
    options.onProgress?.(progress);
  }
  function reportUploadLimit(code: string) {
    if (code !== ERR_SYNC_QUOTA && code !== ERR_SYNC_RECORD_QUOTA && code !== ERR_SYNC_FILE_TOO_LARGE) return;
    // One actionable notice for the whole batch, with account capacity first
    // and the plan's file storage before the reading-data ceiling.
    if (progress.uploadErrorCode === ERR_SYNC_QUOTA) return;
    if (isAccountCapacity(progress.uploadErrorCode) && !isAccountCapacity(code)) return;
    report({ uploadErrorCode: code });
  }
  let lastPublishAttemptAt = 0;
  /** The last time a quota-refused file was sent to ask a backend without a
   *  quota reading for room, and that file while its answer is pending. */
  let lastQuotaProbeAt: number | null = null;
  let quotaProbeKey: string | null = null;
  /** The last file pass took a full batch and shortened the queue. */
  let blobPassFull = false;

  /**
   * Seal one event for the mailbox. One that would outweigh a relay record
   * sends its body ahead as a sealed blob and travels as a small reference
   * record (sync-envelope, event envelope v2): no event the domain commits is
   * too large to sync, and none is trimmed to fit.
   */
  async function sealForPush(key: Uint8Array, event: PlainEvent): Promise<SealedEvent> {
    const sealed = sealEvent(key, event);
    if (JSON.stringify(sealed).length <= maxEventBytes) return sealed;
    const blobKey = eventBodyBlobKey(event.id);
    const body = encodeEventBody(event);
    if (body.length > SYNC_MAX_EVENT_BODY_BYTES) {
      // The relay refuses it as too large; sending it every cycle would only
      // re-upload a guaranteed refusal. The event stays queued.
      throw new AppError(
        ERR_SYNC_FILE_TOO_LARGE,
        `sync: event ${event.id}'s body is ${body.length} bytes, over ${SYNC_MAX_EVENT_BODY_BYTES}`,
      );
    }
    await uploadBlob(key, blobKey, memorySource(body));
    return sealEventReference(key, event, { blobKey, byteSize: body.length });
  }

  /**
   * Push `records`, splitting the batch around records the relay refuses as
   * such: halves are retried until each refusal is one record, which stays
   * queued (`failed`) while everything else lands. Assigned seqs collect in
   * `assigned` as they arrive, so a later failure cannot lose them. Any other
   * failure (network, 5xx, the session, the account's quotas) marks the
   * records failed and ends the pass.
   */
  async function pushRecords(records: SealedEvent[], assigned: Array<[string, number]>): Promise<void> {
    if (records.length === 0) return;
    let seqs: Record<string, number>;
    try {
      seqs = await relay.pushEvents(records);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!isRecordRefusal(error)) {
        await store.markEventsFailed(
          records.map((record) => record.id),
          message,
        );
        throw error;
      }
      if (records.length === 1) {
        log.warn(`the relay refused event ${records[0].id}; it stays queued and the rest go on`, error);
        await store.markEventsFailed([records[0].id], message);
        return;
      }
      const middle = Math.ceil(records.length / 2);
      await pushRecords(records.slice(0, middle), assigned);
      await pushRecords(records.slice(middle), assigned);
      return;
    }
    for (const record of records) {
      if (typeof seqs[record.id] === "number") assigned.push([record.id, seqs[record.id]]);
    }
  }

  async function pushOnce(): Promise<number> {
    const key = requireKey();
    let pushed = 0;
    // The outbox is paged by stamp, not re-read from the top: whatever this
    // pass leaves queued sits behind the cursor instead of in front of it.
    let after: HlcStamp | undefined;
    for (;;) {
      const batch = await store.outboxEvents(batchSize, after);
      if (batch.length === 0) break;
      if (after && !stampAfter(batch[0].hlc, after)) {
        log.error("the event outbox ignored its paging cursor; ending the push pass");
        break;
      }
      after = batch[batch.length - 1].hlc;
      // The phase is announced when a batch leaves, not after it landed: the
      // surfaces narrating the cycle would otherwise still name the stage
      // before (files) for as long as the relay takes to answer.
      report({ phase: "push", pushed });
      const records: SealedEvent[] = [];
      for (const event of batch) {
        try {
          records.push(await sealForPush(key, event));
        } catch (error) {
          // Only a large event's body upload can fail here. Signed out or
          // throttled ends the pass; anything else holds back this event alone.
          await store.markEventsFailed([event.id], error instanceof Error ? error.message : String(error));
          if (isAccountRefusal(error)) throw error;
          if (isPermanentBlobRefusal(error)) reportUploadLimit(classifyBlobRejection(error));
          log.warn(`event ${event.id} could not send its body; it stays queued`, error);
        }
      }
      const assigned: Array<[string, number]> = [];
      try {
        await pushRecords(records, assigned);
      } finally {
        if (assigned.length > 0) {
          await store.markEventsPushed(assigned);
          pushed += assigned.length;
          report({ phase: "push", pushed });
        }
      }
      if (batch.length < batchSize) break;
    }
    if (pushed > 0) await store.touch("push");
    return pushed;
  }

  /** Open a pulled record; a reference fetches and opens its body first. */
  async function openPulled(key: Uint8Array, sealed: SealedEvent): Promise<PlainEvent> {
    const opened = openEventEnvelope(key, sealed);
    if (opened.kind === "event") return opened.event;
    const body = await readRemoteBlob(key, opened.reference.blobKey);
    if (!body) {
      // The body is uploaded before its record is pushed, so this is a relay
      // that lost it. Fail the page rather than merge less than the event.
      throw new Error(`sync: event ${sealed.id}'s body ${opened.reference.blobKey} is missing on the relay`);
    }
    return decodeEventBody(sealed, opened.reference, body);
  }

  async function openPage(key: Uint8Array, records: SealedEvent[]): Promise<PlainEvent[]> {
    const events: PlainEvent[] = [];
    for (const record of records) events.push(await openPulled(key, record));
    return events;
  }

  async function pullOnce(): Promise<number> {
    return (await pullPages()).merged;
  }

  /**
   * The pull, page by page. `merged` counts every event it handed to the
   * store; `received` only those other devices wrote — this device's own
   * pushes come back with the pull too, and are not news to it.
   */
  async function pullPages(): Promise<{ merged: number; received: number }> {
    const key = requireKey();
    const own = await store.deviceId();
    let received = 0;
    // A previous session may have staged events it never finalized (crash,
    // killed process); heal before pulling more on top. No-op normally.
    await store.finalizeStaged();
    let after = await store.eventsCursor();
    let merged = 0;
    // Once a page falls behind the local HLC frontier, `applyRemote` rebuilds
    // the projections by full replay — and every later page of the same
    // backlog is behind the frontier too, so replaying per page would cost
    // O(pages × log). After the first replayed full page, switch to staging:
    // remaining pages enter the log untouched and ONE replay finishes the job.
    let staging = false;
    // Announced before the first page is asked for, for the same reason as
    // the push: waiting on the relay is part of receiving.
    report({ phase: "pull", pulled: merged, received });
    try {
      for (;;) {
        const page = await relay.pullEvents(after, batchSize);
        if (page.events.length > 0) {
          // Clock BEFORE content: once a stamp has been seen, no later local
          // stamp may sort under it — even if decrypting then fails.
          observe(page.events.map((e) => e.hlc));
          const plains = await openPage(key, page.events);
          // A pulled id is a held id: the seqs settle push bookkeeping too.
          const seqs = page.seqs && page.seqs.length === page.events.length ? page.seqs : undefined;
          if (staging) {
            await store.stageRemote(plains, seqs);
          } else {
            const outcome = await store.applyRemote(plains, seqs);
            if (outcome.replayed && (page.events.length === batchSize || page.more)) staging = true;
          }
          await store.setEventsCursor(page.next, maxStamp(page.events.map((e) => e.hlc)));
          merged += page.events.length;
          options.onRemoteLanded?.();
          received += plains.filter((event) => event.hlc.deviceId !== own).length;
          report({ phase: "pull", pulled: merged, received });
        }
        after = page.next;
        if (page.events.length < batchSize && !page.more) break;
      }
    } finally {
      // Also runs when a mid-backlog page throws: whatever made it into the
      // log must reach the projections before anyone reads them.
      if (staging) await store.finalizeStaged();
    }
    await store.touch("pull");
    return { merged, received };
  }

  // ── Verification ──────────────────────────────────────────────────────────

  /** What `byteSize` plaintext bytes seal to, in the format upload would pick. */
  function expectedSeal(byteSize: number): { bytes: number; parts: number } {
    if (byteSize <= blobChunkBytes) return { bytes: byteSize + SEAL_OVERHEAD, parts: 0 };
    const parts = Math.ceil(byteSize / blobChunkBytes);
    return { bytes: byteSize + SEAL_OVERHEAD * parts, parts };
  }

  async function verifyOnce(): Promise<number> {
    requireKey();
    let settled = 0;
    report({ phase: "verify", verified: 0 });
    // Events: ask by id, in batches. Without the endpoint, the pessimistic
    // answer (everything owes a push) is the old behaviour, made explicit.
    if (!relay.haveEvents) {
      settled += await store.assumeEventsMissing();
    } else {
      for (;;) {
        const ids = await store.unverifiedEvents(HAVE_BATCH);
        if (ids.length === 0) break;
        let held: Record<string, number>;
        try {
          held = await relay.haveEvents(ids);
        } catch (error) {
          if (!isUnsupportedByRelay(error, 404)) throw error;
          log.warn("relay has no /v1/events/have; unverified events will be pushed");
          settled += await store.assumeEventsMissing();
          break;
        }
        const known: Array<[string, number]> = [];
        const missing: string[] = [];
        for (const id of ids) {
          const seq = held[id];
          if (typeof seq === "number") known.push([id, seq]);
          else missing.push(id);
        }
        await store.resolveEvents(known, missing);
        settled += ids.length;
        report({ verified: settled });
        if (ids.length < HAVE_BATCH) break;
      }
    }
    // Blobs: HEAD each; "present" means the relay holds exactly what these
    // bytes would seal to, so a half-staged or differently-sized object is
    // re-uploaded rather than trusted.
    if (!relay.headBlob) {
      settled += await store.assumeBlobsMissing();
    } else {
      for (;;) {
        const tasks = await store.unverifiedBlobs(HEAD_BATCH);
        if (tasks.length === 0) break;
        const present: BlobVersion[] = [];
        const absent: string[] = [];
        let unsupported = false;
        for (const task of tasks) {
          let head: { bytes: number; parts: number } | null;
          try {
            head = await relay.headBlob(task.key);
          } catch (error) {
            if (!isUnsupportedByRelay(error, 405)) throw error;
            unsupported = true;
            break;
          }
          if (!head) {
            absent.push(task.key);
            continue;
          }
          const held: BlobVersion = { key: task.key, sha256: task.sha256 };
          if (task.byteSize === null) {
            present.push(held);
            continue;
          }
          const expected = expectedSeal(task.byteSize);
          if (head.parts === expected.parts && head.bytes === expected.bytes) present.push(held);
          else absent.push(task.key);
        }
        if (unsupported) {
          log.warn("relay has no blob HEAD; unverified blobs will be uploaded");
          settled += await store.assumeBlobsMissing();
          break;
        }
        await store.resolveBlobs(present, absent);
        settled += tasks.length;
        report({ verified: settled });
        if (tasks.length < HEAD_BATCH) break;
      }
    }
    return settled;
  }

  // ── Bootstrap, backfill, checkpoints ──────────────────────────────────────

  async function bootstrapOnce(): Promise<"restored" | "skipped"> {
    if (!relay.latestSnapshot) return "skipped";
    const key = requireKey();
    if ((await store.eventsCursor()) !== 0) return "skipped";
    const schema = await store.schemaVersion();
    let snapshot: SnapshotMeta | null;
    try {
      snapshot = await relay.latestSnapshot(schema);
    } catch (error) {
      if (!isUnsupportedByRelay(error, 404)) throw error;
      return "skipped";
    }
    if (!snapshot) return "skipped";
    report({ phase: "bootstrap" });
    // Download through the ordinary sealed path: the bytes land in the local
    // blob store under the snapshot key, then the store adopts them.
    const fetched = await fetchBlobWith(key, snapshot.blobKey);
    if (fetched === "absent") {
      log.warn(`published snapshot ${snapshot.blobKey} is missing on the relay; replaying instead`);
      return "skipped";
    }
    try {
      const info = await store.restoreBootstrapCheckpoint(snapshot.blobKey);
      // The projections now reflect stamps up to the frontier: the clock must
      // sort every local write after it.
      observe([info.hlc]);
      log.info(
        `bootstrapped from checkpoint ${info.blobKey} (frontier seq ${info.remoteSeq}, ${info.eventCount} events)`,
      );
      options.onRemoteLanded?.();
      return "restored";
    } catch (error) {
      const code = errorCode(error);
      if (code === ERR_SYNC_CHECKPOINT_PRECONDITION || code === ERR_SYNC_CHECKPOINT_MISMATCH) {
        // Confirmed local history exists, or the snapshot is from another
        // build: the full replay is the honest path and always available.
        log.warn(`snapshot ${snapshot.blobKey} not adopted (${code}); replaying the mailbox`);
        return "skipped";
      }
      throw error;
    }
  }

  async function backfillOnce(maxPages = BACKFILL_PAGES_PER_CYCLE): Promise<{ appended: number; remaining: number }> {
    let status = await store.backfillStatus();
    if (!status) return { appended: 0, remaining: 0 };
    const key = requireKey();
    let appended = 0;
    report({
      phase: "backfill",
      backfilled: 0,
      backfillFrontier: status.frontierSeq,
      backfillCursor: status.cursor,
    });
    for (let page = 0; page < maxPages && !status.complete; page += 1) {
      const pulled = await relay.pullEvents(status.cursor, batchSize);
      const seqs = pulled.seqs;
      if (!seqs || seqs.length !== pulled.events.length) {
        // A feed without seqs cannot say where the frontier falls; the
        // backfill waits for a relay that numbers events.
        log.warn("backfill needs per-event seqs; the feed provides none");
        break;
      }
      const records: SealedEvent[] = [];
      const kept: number[] = [];
      for (let i = 0; i < pulled.events.length; i += 1) {
        if (seqs[i] > status.frontierSeq) break;
        records.push(pulled.events[i]);
        kept.push(seqs[i]);
      }
      const events = await openPage(key, records);
      if (events.length === 0) {
        // Past the frontier (or an empty mailbox): let the store settle.
        status = (await store.settleBackfill()) ?? { ...status, complete: true };
        break;
      }
      observe(events.map((e) => e.hlc));
      const outcome = await store.backfillEvents(events, kept);
      appended += outcome.appended;
      status = { frontierSeq: status.frontierSeq, cursor: outcome.cursor, complete: outcome.complete };
      report({ backfilled: appended, backfillCursor: outcome.cursor });
      if (outcome.replayed) log.info("backfill complete; deferred replay applied");
      if (pulled.events.length < batchSize) {
        status = (await store.settleBackfill()) ?? { ...status, complete: true };
        break;
      }
    }
    const remaining = status.complete ? 0 : Math.max(0, status.frontierSeq - status.cursor);
    return { appended, remaining };
  }

  async function checkpointOnce(
    options: { pushedThisCycle?: number } = {},
  ): Promise<{ cut: boolean; published: boolean }> {
    report({ phase: "checkpoint" });
    const cut = (await store.maintainCheckpoint()) !== null;
    let published = false;
    // A push this cycle assigned seqs past the cursor, so the log is not
    // mailbox-exact until the next pull hands them back — the relay's
    // doorbell rings for our own append, and that cycle publishes. Not an
    // attempt, so it is not throttled.
    const pushedThisCycle = options.pushedThisCycle ?? 0;
    if (
      pushedThisCycle === 0 &&
      relay.latestSnapshot &&
      relay.publishSnapshot &&
      clock() - lastPublishAttemptAt >= publishRetryMs
    ) {
      published = await publishIfDue();
    }
    return { cut, published };
  }

  /**
   * Publish when the account has no checkpoint for this schema (and the
   * mailbox is worth one), or when the published one is PUBLISH_EVERY_EVENTS
   * behind our cursor. The store enforces the real precondition — the log is
   * mailbox-exact — by refusing to cut otherwise.
   */
  async function publishIfDue(): Promise<boolean> {
    const key = requireKey();
    if (!relay.latestSnapshot || !relay.publishSnapshot) return false;
    const counts = await store.outboxCounts();
    if (counts.events > 0 || counts.unverifiedEvents > 0) return false;
    if ((await store.backfillStatus()) !== null) return false;
    const cursor = await store.eventsCursor();
    const schema = await store.schemaVersion();
    let existing: SnapshotMeta | null;
    try {
      existing = await relay.latestSnapshot(schema);
    } catch (error) {
      if (!isUnsupportedByRelay(error, 404)) throw error;
      lastPublishAttemptAt = clock();
      return false;
    }
    const due = existing ? cursor - existing.frontierSeq >= publishEveryEvents : cursor >= publishMinEvents;
    if (!due) return false;
    let info: CheckpointInfo;
    try {
      info = await store.preparePublishCheckpoint();
    } catch (error) {
      if (errorCode(error) === ERR_SYNC_CHECKPOINT_PRECONDITION) {
        // Cheap checks only, nothing was cut: try again next cycle.
        log.info("checkpoint publish skipped: the log is not mailbox-exact right now");
        return false;
      }
      throw error;
    }
    // A file was cut and is about to be uploaded: this is the attempt the
    // throttle paces.
    lastPublishAttemptAt = clock();
    if (info.remoteSeq === null) return false;
    try {
      const source = await localSource(info.blobKey);
      if (!source) {
        log.warn(`checkpoint ${info.blobKey} has no local bytes; not published`);
        return false;
      }
      await uploadBlob(key, info.blobKey, source);
    } catch (error) {
      // A checkpoint is an optimisation for the NEXT device, never a
      // condition of this one's sync: an account out of room (413) keeps
      // pushing events and pulling covers, and tries the upload again once
      // the throttle lapses. Transient failures still surface as the cycle's.
      if (!isPermanentBlobRefusal(error)) throw error;
      log.warn(`checkpoint ${info.blobKey} not published: the relay refused the upload`, error);
      reportUploadLimit(classifyBlobRejection(error));
      return false;
    }
    const outcome = await relay.publishSnapshot({
      blobKey: info.blobKey,
      frontierSeq: info.remoteSeq,
      schemaVersion: info.schemaVersion,
      byteSize: info.byteSize,
      deviceId: await store.deviceId(),
    });
    if (outcome === "conflict") {
      // Someone published something at least as fresh meanwhile: our upload
      // is redundant on the shelf (the local file stays a replay base).
      await relay.deleteBlob?.(info.blobKey);
      log.info(`checkpoint ${info.blobKey} not published: a fresher one exists`);
      return false;
    }
    await store.markCheckpointPublished(info.id);
    log.info(`published checkpoint ${info.blobKey} at seq ${info.remoteSeq}`);
    return true;
  }

  /**
   * The first part an upload still has to send: the parts the relay already
   * holds for this very upload (an earlier attempt cut off by a quit, a lost
   * connection or a timeout) are not sent again. Parts of other content under
   * the same key carry another upload id and never count. A backend that
   * cannot say starts from part 0.
   */
  async function resumePoint(blobKey: string, parts: number, upload: string): Promise<number> {
    if (!relay.stagedBlobParts) return 0;
    let staged: number | null;
    try {
      staged = await relay.stagedBlobParts(blobKey, parts, upload);
    } catch (error) {
      // A relay without blob HEAD at all: the old path, from part 0.
      if (isUnsupportedByRelay(error, 405)) return 0;
      throw error;
    }
    if (staged === null || !Number.isInteger(staged) || staged <= 0) return 0;
    const start = Math.min(staged, parts);
    log.info(`${blobKey}: the relay holds ${start} of ${parts} parts from an earlier attempt; resuming`);
    return start;
  }

  /** Upload one blob: whole (v1) at or under a chunk, sealed parts + commit
   *  (v2) above it, reading one part at a time and resuming after the parts
   *  an earlier attempt left on the relay. Part progress lands in the cycle
   *  counters as it moves. `source.unchanged` may stop the upload. */
  async function uploadBlob(key: Uint8Array, blobKey: string, source: UploadSource): Promise<void> {
    if (source.size <= blobChunkBytes) {
      const bytes = await source.read(0, source.size);
      await source.unchanged?.();
      await relay.putBlob(blobKey, sealBlob(key, blobKey, bytes));
      return;
    }
    const parts = Math.ceil(source.size / blobChunkBytes);
    const upload =
      source.digest === null ? undefined : blobUploadId(key, blobKey, parts, blobChunkBytes, source.digest);
    const start = upload === undefined ? 0 : await resumePoint(blobKey, parts, upload);
    report({ blobPartsDone: start, blobPartsTotal: parts });
    for (let index = start; index < parts; index += 1) {
      const offset = index * blobChunkBytes;
      const chunk = await source.read(offset, Math.min(blobChunkBytes, source.size - offset));
      // A part staged under this upload's id must hold this content: a later
      // attempt trusts it without reading it back. `read` answers for that.
      await source.unchanged?.();
      await relay.putBlobPart(blobKey, index, parts, sealBlobPart(key, blobKey, index, parts, chunk), upload);
      report({ blobPartsDone: index + 1 });
    }
    await source.unchanged?.();
    await relay.commitBlob(blobKey, parts, upload);
  }

  /**
   * A local blob to upload, read part by part. Its digest is read before the
   * first part and names the upload, and every read asks for bytes of that
   * content: a file replaced while its parts were moving (a cover re-extracted,
   * a book file swapped) must not be published as a mix of both. Asking for
   * the digest before and after a read would not do: a cover changed and
   * changed back in between answers the same both times. The new content is
   * queued again anyway, as a new upload that resumes nothing of the old one.
   * Null when there are no local bytes to send.
   */
  async function localSource(blobKey: string): Promise<UploadSource | null> {
    const info = await store.blobInfo(blobKey);
    if (!info || info.byteSize <= 0) return null;
    return {
      size: info.byteSize,
      digest: info.sha256,
      read: async (offset, length) => {
        const bytes = await store.readBlobRange(blobKey, offset, length, info.sha256);
        if (bytes.length !== length) {
          throw new Error(`sync: ${blobKey} changed while it was uploading; it will upload again`);
        }
        return bytes;
      },
      unchanged: async () => {
        const now = await store.blobInfo(blobKey);
        if (!now || now.byteSize !== info.byteSize || now.sha256 !== info.sha256) {
          throw new Error(`sync: ${blobKey} changed while it was uploading; it will upload again`);
        }
      },
    };
  }

  /**
   * A quota refusal is about the account, not the blob: when the account has
   * room again (a tier bought, or a removed book's files reclaimed from the
   * relay by `reclaimRelayBlobs` once every device's view agrees nothing
   * names them), whatever now fits goes back into the outbox — greedily in outbox order (covers first), against the
   * headroom the relay reports, so a pass never queues more than can land.
   * Costs nothing while nothing is quota-rejected; one account read otherwise.
   */
  async function requeueQuotaRejected(): Promise<number> {
    const rejected = await store.quotaRejectedBlobs();
    if (rejected.length === 0) return 0;
    if (!relay.blobQuota) return probeQuotaRejected(rejected);
    const quota = await relay.blobQuota();
    let headroom = quota.maxBytes === null ? Number.POSITIVE_INFINITY : quota.maxBytes - quota.usedBytes;
    const fits: string[] = [];
    for (const blob of rejected) {
      if (blob.byteSize === null) continue;
      const sealed = expectedSeal(blob.byteSize).bytes;
      if (sealed > headroom) continue;
      headroom -= sealed;
      fits.push(blob.key);
    }
    if (fits.length > 0) {
      await store.requeueBlobs(fits);
      log.info(`re-queued ${fits.length} blob(s) the account now has room for`);
    }
    // A refused file leaves the ordinary outbox. Keep reporting the shortfall
    // on later cycles (including after restart) until a retry can actually fit.
    if (fits.length < rejected.length) reportUploadLimit(ERR_SYNC_QUOTA);
    return fits.length;
  }

  /**
   * A backend that cannot report its room (no `blobQuota`) still frees it: a
   * WebDAV user clears space, a plan grows. Without a reading, the only way
   * to know is to try — so at most every QUOTA_PROBE_MS the smallest refused
   * file goes back into the outbox as a probe. When it lands, the backend
   * evidently has room and every other refused file follows it; when it is
   * refused again, it waits for the next probe like the rest.
   *
   * The notice follows the backend's latest answer: shown from a refusal
   * until a probe lands, but not while a probe waits in the outbox for its
   * answer (a pass bounded by `blobBatchSize` may reach it a cycle later) —
   * otherwise the cycle whose pass finally lands it would still say "full".
   */
  async function probeQuotaRejected(rejected: Array<{ key: string; byteSize: number | null }>): Promise<number> {
    if (lastQuotaProbeAt !== null && clock() - lastQuotaProbeAt < QUOTA_PROBE_MS) {
      if (quotaProbeKey === null) reportUploadLimit(ERR_SYNC_QUOTA);
      return 0;
    }
    lastQuotaProbeAt = clock();
    const [probe] = [...rejected].sort(
      (a, b) => (a.byteSize ?? Number.POSITIVE_INFINITY) - (b.byteSize ?? Number.POSITIVE_INFINITY),
    );
    quotaProbeKey = probe.key;
    await store.requeueBlobs([probe.key]);
    log.info(`asking the backend for room again with ${probe.key}`);
    // No notice yet: the probe's own answer says whether room is still short.
    return 1;
  }

  /** The probe landed: the backend has room, so the other refused files go too. */
  async function quotaProbeLanded(key: string): Promise<void> {
    if (key !== quotaProbeKey) return;
    quotaProbeKey = null;
    lastQuotaProbeAt = null;
    const rest = (await store.quotaRejectedBlobs()).map((blob) => blob.key);
    if (rest.length === 0) return;
    await store.requeueBlobs(rest);
    log.info(`the backend has room again; re-queued ${rest.length} refused blob(s)`);
  }

  async function syncBlobsOnce(): Promise<number> {
    const key = requireKey();
    await requeueQuotaRejected();
    const tasks = await store.outboxBlobs(blobBatchSize);
    let uploaded = 0;
    /** Files that left the queue on their own account: sent, or refused for
     *  what they are. A file refused for want of room says nothing of the next. */
    let settled = 0;
    let failed = 0;
    blobPassFull = false;
    report({ phase: "blobs", blobsDone: 0, blobsTotal: tasks.length, blobsUploaded: 0, blobsFailed: 0 });
    for (const task of tasks) {
      report({ blobKey: task.key, blobDirection: "up", blobPartsDone: 0, blobPartsTotal: 0 });
      // Whatever comes of the attempt is recorded for these bytes alone.
      let sent: BlobVersion = { key: task.key, sha256: task.sha256 };
      try {
        const source = await localSource(task.key);
        if (!source) {
          // Manifest-only or vanished bytes: nothing to push, ever.
          await store.markBlobsRejected([sent], ERR_SYNC_NO_LOCAL_BYTES);
          if (task.key === quotaProbeKey) quotaProbeKey = null;
          settled += 1;
          continue;
        }
        sent = { key: task.key, sha256: source.digest };
        await uploadBlob(key, task.key, source);
        await store.markBlobsPushed([sent]);
        uploaded += 1;
        settled += 1;
        await quotaProbeLanded(task.key);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (isAccountRefusal(error)) {
          // Signed out or throttled: the blob stays queued, and the cycle
          // fails with the relay's answer so the scheduler can act on it.
          await store.markBlobsFailed([sent], message);
          failed += 1;
          throw error;
        }
        // A permanent refusal (too large, malformed, a transport's coded
        // rejection) — retrying re-uploads the whole file into a guaranteed
        // refusal every cycle. Only transient failures stay queued. One stuck
        // blob never dams the queue behind it.
        if (isPermanentBlobRefusal(error)) {
          log.warn("blob upload rejected", error);
          const code = classifyBlobRejection(error);
          reportUploadLimit(code);
          await store.markBlobsRejected([sent], code);
          // That refusal is the backend's latest answer about its room.
          if (code === ERR_SYNC_QUOTA && !relay.blobQuota) lastQuotaProbeAt = clock();
          if (!isAccountCapacity(code)) settled += 1;
          // A refused probe has had its answer.
          if (task.key === quotaProbeKey) quotaProbeKey = null;
        } else {
          await store.markBlobsFailed([sent], message);
          failed += 1;
        }
      } finally {
        report({
          blobsDone: progress.blobsDone + 1,
          blobsUploaded: uploaded,
          blobsFailed: failed,
          blobKey: null,
          blobDirection: null,
          blobPartsDone: 0,
          blobPartsTotal: 0,
        });
      }
    }
    // Only a pass that shortened the queue says more are worth asking for
    // soon; one whose files all failed, or met a full account, waits like any
    // other failure. Files refused for their size must not hold up the ones
    // behind them.
    blobPassFull = tasks.length >= blobBatchSize && settled > 0;
    return uploaded;
  }

  /** The main object and the version it names; null version from a backend
   *  that names none (an older relay, a plugin transport). */
  async function readMain(key: string): Promise<{ bytes: Uint8Array; version: string | null } | null> {
    if (relay.getBlobVersioned) return relay.getBlobVersioned(key);
    const bytes = await relay.getBlob(key);
    return bytes ? { bytes, version: null } : null;
  }

  /**
   * Read `key` with `read`, its part reads pinned to the version the main
   * object names. A commit of newer content sweeps the old version's parts
   * once its descriptor is in place, so a pinned part read that finds its
   * version gone (404) reads the main object again and starts over on the
   * version it names now: a reader gets one whole version, never a mix. A
   * 404 under the same version again is a part the relay lost, and stands.
   * Null when the key is absent.
   */
  async function readPinned<T>(
    key: string,
    read: (wire: Uint8Array, version: string | null) => Promise<T>,
  ): Promise<T | null> {
    let gone: { version: string; error: unknown } | null = null;
    for (let follows = 0; ; follows += 1) {
      const main = await readMain(key);
      if (!main) return null;
      if (gone && main.version === gone.version) throw gone.error;
      try {
        return await read(main.bytes, main.version);
      } catch (error) {
        const versionGone = main.version !== null && (error as { status?: number }).status === 404;
        if (!versionGone || follows >= MAX_VERSION_FOLLOWS) throw error;
        log.info(`${key}: version ${main.version} was replaced during the download; reading the current one`);
        gone = { version: main.version as string, error };
      }
    }
  }

  /** A whole remote blob opened in memory — for event bodies, which are
   *  applied as events and so are held in memory anyway. */
  async function readRemoteBlob(masterKey: Uint8Array, key: string): Promise<Uint8Array | null> {
    return readPinned(key, async (wire, version) => {
      const head = decodeBlobHead(wire);
      if (head.format === "v1") return openBlob(masterKey, key, wire);
      const parts: Uint8Array[] = [];
      let total = 0;
      for (let index = 0; index < head.partCount; index += 1) {
        const sealed = await relay.getBlobPart(key, index, version ?? undefined);
        const part = openBlobPart(masterKey, key, index, head.partCount, sealed);
        parts.push(part);
        total += part.length;
      }
      const whole = new Uint8Array(total);
      let offset = 0;
      for (const part of parts) {
        whole.set(part, offset);
        offset += part.length;
      }
      return whole;
    });
  }

  async function fetchBlob(key: string): Promise<"fetched" | "absent"> {
    return fetchBlobWith(requireKey(), key);
  }

  async function fetchBlobWith(masterKey: Uint8Array, key: string): Promise<"fetched" | "absent"> {
    let reported = false;
    // Before the relay answers: its copy can be deleted while the bytes travel.
    const basis = await store.blobDownloadBasis();
    let landed: boolean | null;
    try {
      landed = await readPinned(key, async (wire, version) => {
        const head = decodeBlobHead(wire);
        report({ phase: "blobs", blobKey: key, blobDirection: "down" });
        reported = true;
        if (head.format === "v1") {
          const bytes = openBlob(masterKey, key, wire);
          const whole = await store.openBlobDownload(key, 1, `v1:${blobContentDigest(bytes)}`, basis);
          if (whole.nextPart === 0) await whole.appendPart(0, bytes);
          return whole.commit();
        }
        // Chunked: each part is opened (its AEAD verified) and lands on disk
        // before the next is fetched, so a large book never assembles in
        // memory, and a failure at part k leaves parts 0..k-1 for the next
        // attempt to resume after — of the same version only: the staging is
        // keyed by it, so parts of a newer version never follow an older
        // one's. Only verified plaintext is ever staged.
        const download = await store.openBlobDownload(key, head.partCount, version, basis);
        report({ blobPartsDone: download.nextPart, blobPartsTotal: head.partCount });
        for (let index = download.nextPart; index < head.partCount; index += 1) {
          const partWire = await relay.getBlobPart(key, index, version ?? undefined);
          await download.appendPart(index, openBlobPart(masterKey, key, index, head.partCount, partWire));
          report({ blobPartsDone: index + 1 });
        }
        return download.commit();
      });
    } finally {
      if (reported) report({ blobKey: null, blobDirection: null, blobPartsDone: 0, blobPartsTotal: 0 });
    }
    if (landed === null) return "absent";
    if (landed) return "fetched";
    // What the reader put there meanwhile stands; removed, there is nothing.
    log.info(`${key} changed here while it was downloading; the download is dropped`);
    return (await store.blobInfo(key)) ? "fetched" : "absent";
  }

  async function hasBlobs(keys: readonly string[]): Promise<Record<string, boolean> | "unsupported"> {
    if (!relay.headBlob) return "unsupported";
    const held: Record<string, boolean> = {};
    for (const key of keys) {
      try {
        held[key] = (await relay.headBlob(key)) !== null;
      } catch (error) {
        if (isUnsupportedByRelay(error, 405)) return "unsupported";
        throw error;
      }
    }
    return held;
  }

  return {
    pushOnce,
    pullOnce,
    verifyOnce,
    syncBlobsOnce,
    bootstrapOnce,
    backfillOnce,
    checkpointOnce,
    fetchBlob,
    hasBlobs,
    async syncOnce() {
      progress = freshProgress();
      report({});
      // Verify first: an account adoption leaves every local row
      // `unverified`, and only rows the relay has disowned (now `pending`)
      // may sit on top of a restored checkpoint.
      const verified = await verifyOnce();
      // Before anything is pushed: a restore needs a log that holds nothing
      // but unconfirmed local writes.
      const bootstrapped = (await bootstrapOnce()) === "restored";
      // Upload BEFORE the pull. A device back from a long gap may owe a
      // backlog of many pages, and a drop anywhere in it (network, a phone
      // sent to the background, a page that will not apply) used to end the
      // cycle with this device's own edits still queued — for as many
      // sessions as the backlog took. Sending first is safe: every event was
      // stamped when it was committed, merging is a pure function of the log
      // (docs/architecture/sync-engine.md), and the order in which the relay
      // receives events decides nothing; the pull still observes each stamp
      // before it applies the event. Files go before events because the
      // native outbox holds a new book's events until its file is confirmed.
      let blobs = 0;
      let pushed = 0;
      let uploadError: unknown = null;
      blobPassFull = false;
      for (const step of ["blobs", "push"] as const) {
        try {
          if (step === "blobs") blobs = await syncBlobsOnce();
          else pushed = await pushOnce();
        } catch (error) {
          // Signed out or throttled: the pull would get the same answer.
          if (isAccountRefusal(error)) throw error;
          // Anything else (an event quota that is full, a relay that is
          // down for writes) must not keep other devices' changes out.
          log.warn(`sync upload (${step}) failed; pulling anyway`, error);
          uploadError ??= error;
        }
      }
      // The pull commits its cursor page by page, so a failure part-way keeps
      // what landed and the next cycle resumes there.
      const { merged: pulled, received } = await pullPages();
      const backfill = await backfillOnce();
      if (uploadError !== null) throw uploadError;
      await checkpointOnce({ pushedThisCycle: pushed });
      await reclaimRelayBlobs(store, relay, { pushedThisCycle: pushed });
      return {
        uploadErrorCode: progress.uploadErrorCode,
        pushed,
        pulled,
        received,
        blobs,
        verified,
        backfilled: backfill.appended,
        backfillRemaining: backfill.remaining,
        moreBlobs: blobPassFull,
        blobsFailed: progress.blobsFailed,
        bootstrapped,
      };
    },
  };
}

/**
 * Retry pacing for the scheduler: exponential from the base interval, capped.
 * Pure so the policy is testable without timers.
 */
export function nextSyncDelayMs(
  consecutiveFailures: number,
  { baseMs = 5 * 60_000, maxMs = 30 * 60_000 }: { baseMs?: number; maxMs?: number } = {},
): number {
  if (consecutiveFailures <= 0) return baseMs;
  return Math.min(baseMs * 2 ** consecutiveFailures, maxMs);
}
