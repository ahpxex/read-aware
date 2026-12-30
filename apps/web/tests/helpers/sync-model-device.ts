/**
 * A device's local side for the sync engine, written to the native store's
 * contract (crates/store: storage/sync.rs, events.rs, blobs.rs,
 * blob_reclaim.rs, checkpoints.rs) rather than to what the engine happens to
 * call — the stand-in the model-based and fault suites run the real engine
 * against.
 *
 * Why not the real store: it is Rust over SQLite behind Tauri IPC, which a
 * `bun test` process cannot load. The headless shell (tests/headless/shell.ts)
 * has no sync store either. So this file restates the rules the engine relies
 * on, each next to the SQL it mirrors, and holds them as strictly as the store
 * does:
 *
 *  - the log is keyed by event id (INSERT OR IGNORE): a redelivered event is
 *    never appended or applied twice, and a remote event reusing a logged HLC
 *    stamp is skipped, as `insert_event_row` does;
 *  - push bookkeeping: local writes enter the outbox `pending`; a pulled id
 *    with a seq settles as `synced` whatever it was; `unverified` rows settle
 *    only through the verify phase;
 *  - the outbox is HLC-ordered and paged by stamp, and holds a file-backed
 *    book's import and its book-scoped events until the book's file is
 *    `synced` (`sync_outbox_events_inner`);
 *  - merges extend the frontier incrementally, or replay from the bootstrap
 *    checkpoint / from empty, or are deferred (stale) while the log is
 *    incomplete; staging defers to `finalizeStaged`;
 *  - blobs register by content (`register_blob_inner`), tombstone when the
 *    projections stop naming them (queuing the key for relay release), and
 *    settle relay deletions exactly as `blob_reclaim.rs` does;
 *  - checkpoints: publish only from a mailbox-exact log, restore only over
 *    unconfirmed local history, backfill without re-applying.
 *
 * The projections are reduced to what sync can observe: the set of events
 * they reflect. Books and fonts are computed from it in HLC order, which is
 * what names a blob. An event applied into a projection that already reflects
 * it is recorded as a violation: the accumulating projections (reading time)
 * would count it twice.
 *
 * A device survives restarts: `handle()` hands one engine incarnation a view
 * of the store, and `crash()` revokes it — every later call from that
 * incarnation fails without touching anything, as a killed process's would.
 */
import {
  AppError,
  ERR_SYNC_CHECKPOINT_MISMATCH,
  ERR_SYNC_CHECKPOINT_PRECONDITION,
  ERR_SYNC_FILE_TOO_LARGE,
  ERR_SYNC_QUOTA,
  type HlcStamp,
} from "@read-aware/core";
import { blobContentDigest, type PlainEvent } from "@/platform/sync-envelope";
import type {
  BackfillStatus,
  BlobDownload,
  BlobDownloadBasis,
  BlobVersion,
  CheckpointInfo,
  MergeReport,
  SyncLocalStore,
  SyncOutboxCounts,
} from "@/platform/sync/sync-engine";

export type PushState = "pending" | "failed" | "synced" | "unverified";
export type BlobPushState = PushState | "rejected";

type SyncRow = { state: PushState; remoteId: number | null; lastError: string | null };
type BlobRow = {
  /** Null: a manifest row (the projections name the key, no bytes here). */
  bytes: Uint8Array | null;
  sha: string | null;
  deleted: boolean;
};
type BlobSyncRow = { state: BlobPushState; lastError: string | null; order: number };

/** The bootstrap checkpoint, as a replay base: the events its tables reflect. */
type ReplayBase = { hlc: HlcStamp; remoteSeq: number; events: Map<string, PlainEvent>; valid: boolean };

/** The checkpoint file a published snapshot carries (a SQLite file natively). */
type CheckpointFile = { frontierSeq: number; hlc: HlcStamp; events: PlainEvent[] };

export const compareStamps = (a: HlcStamp, b: HlcStamp): number => {
  if (a.wallMs !== b.wallMs) return a.wallMs - b.wallMs;
  if (a.counter !== b.counter) return a.counter - b.counter;
  return a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0;
};
const stampKey = (s: HlcStamp) => `${s.wallMs}:${s.counter}:${s.deviceId}`;
const byStamp = (a: PlainEvent, b: PlainEvent) => compareStamps(a.hlc, b.hlc);

/** `blob_kind`'s sync_required: user data crosses the wire, derived caches do not. */
const syncRequired = (key: string) => /^(bookfile|cover|userfont):/.test(key);

export type ModelProjection = {
  /** Live books: id → whether it is file-backed. */
  books: Map<string, { virtual: boolean }>;
  /** Live fonts: id → blob key. */
  fonts: Map<string, string>;
  /** Keys the projections name. */
  referenced: Set<string>;
};

/** The projections a set of events derives, applied in HLC order. */
export function projectionOf(events: Iterable<PlainEvent>): ModelProjection {
  const books = new Map<string, { virtual: boolean }>();
  const removedBooks = new Set<string>();
  const fonts = new Map<string, string>();
  for (const event of [...events].sort(byStamp)) {
    const payload = event.payload as Record<string, string>;
    switch (event.type) {
      case "book.imported":
        // A removal is final for that book, whatever order it arrives in.
        if (!removedBooks.has(payload.bookId)) books.set(payload.bookId, { virtual: payload.format === "virtual" });
        break;
      case "book.removed":
        removedBooks.add(payload.bookId);
        books.delete(payload.bookId);
        break;
      // A font's id is its file's sha256 (`user_fonts`): the same file
      // imported anywhere is one font, and the later of an import and a
      // removal stands (an upsert, a delete).
      case "userFont.imported":
        fonts.set(payload.fontId, payload.blobKey);
        break;
      case "userFont.removed":
        fonts.delete(payload.fontId);
        break;
    }
  }
  const referenced = new Set<string>();
  for (const [id, book] of books) if (!book.virtual) referenced.add(`bookfile:${id}`);
  for (const key of fonts.values()) referenced.add(key);
  return { books, fonts, referenced };
}

export class ProcessGone extends Error {
  constructor() {
    super("the process that held this store handle is gone");
    this.name = "ProcessGone";
  }
}

export class ModelDevice {
  // ── domain_events + event_sync_state ──
  readonly log = new Map<string, PlainEvent>();
  private readonly stamps = new Map<string, string>();
  readonly sync = new Map<string, SyncRow>();
  // ── projections ──
  /** Events the projections reflect (what `apply_event` has run for). */
  reflected = new Map<string, PlainEvent>();
  stale = false;
  private base: ReplayBase | null = null;
  // ── cursors ──
  private cursor: number | null = null;
  private blobDeletionsCursorValue = 0;
  private backfill: { frontierSeq: number; cursor: number } | null = null;
  // ── blobs ──
  readonly blobs = new Map<string, BlobRow>();
  readonly blobSync = new Map<string, BlobSyncRow>();
  /** blob_remote_release, in release order. */
  readonly released = new Map<string, number>();
  private readonly downloads = new Map<string, { partCount: number; version: string | null; parts: Uint8Array[] }>();
  private order = 0;
  // ── checkpoints ──
  readonly checkpoints: CheckpointInfo[] = [];
  // ── the HLC this device writes with ──
  private clock: HlcStamp;
  /** Contract breaches the store would have let through, for the suite to report. */
  readonly violations: string[] = [];
  /** Every cursor the engine committed, in order. */
  readonly cursorHistory: number[] = [];
  private incarnation = 0;
  private crashAfterCalls: number | null = null;
  private localCounter = 0;

  constructor(
    readonly deviceId: string,
    /** The wall clock this device reads (a test's simulated time). */
    private readonly wallClock: () => number,
    /**
     * Where a cursor stands in the feed, to check it never moves back: the
     * relay's cursor is a seq; a transport feed's carries its position in
     * the low bits under a journal tag (transport-feed.ts).
     */
    private readonly cursorPosition: (cursor: number) => number = (cursor) => cursor,
  ) {
    this.clock = { wallMs: 0, counter: 0, deviceId };
  }

  // ── Local writes (what the domain commits through `commit_events`) ──────────

  /** The next local stamp: past the wall clock, the last stamp, and every
   *  logged event (the clock reseeds from the store's frontier). */
  private nextStamp(): HlcStamp {
    let floor = this.clock;
    for (const event of this.log.values()) if (compareStamps(event.hlc, floor) > 0) floor = event.hlc;
    const wall = this.wallClock();
    const next =
      wall > floor.wallMs
        ? { wallMs: wall, counter: 0, deviceId: this.deviceId }
        : { wallMs: floor.wallMs, counter: floor.counter + 1, deviceId: this.deviceId };
    this.clock = next;
    return next;
  }

  /** The HLC receive rule (`observeRemoteHlcStamps`). */
  observe(stamps: HlcStamp[]): void {
    for (const stamp of stamps) {
      if (compareStamps(stamp, this.clock) > 0) this.clock = { ...stamp, deviceId: this.deviceId };
    }
  }

  commitLocal(type: string, payload: Record<string, unknown>): PlainEvent {
    this.localCounter += 1;
    const event: PlainEvent = {
      id: `${this.deviceId}-${this.localCounter}`,
      type,
      hlc: this.nextStamp(),
      payload,
    };
    if (this.log.has(event.id) || this.stamps.has(stampKey(event.hlc))) {
      throw new Error(`model: local stamp clash for ${event.id}`);
    }
    this.log.set(event.id, event);
    this.stamps.set(stampKey(event.hlc), event.id);
    this.sync.set(event.id, { state: "pending", remoteId: null, lastError: null });
    if (!this.stale) this.applyInto([event]);
    return event;
  }

  /** `put_blob`: bytes land, and the outbox row is decided by content. */
  putBlob(key: string, bytes: Uint8Array): void {
    this.registerBlob(key, bytes);
  }

  // ── Projections ─────────────────────────────────────────────────────────────

  projection(): ModelProjection {
    return projectionOf(this.reflected.values());
  }

  /** Incremental apply, in HLC order. */
  private applyInto(events: PlainEvent[]): void {
    for (const event of [...events].sort(byStamp)) {
      if (this.reflected.has(event.id)) {
        this.violations.push(`${this.deviceId}: event ${event.id} applied twice to the projections`);
        continue;
      }
      this.reflected.set(event.id, event);
    }
    this.afterProjectionChange();
  }

  private logComplete(): boolean {
    return this.backfill === null;
  }

  /** `replay_projections`: from the bootstrap base when it is still valid,
   *  else from empty once the log is complete; false when neither can run. */
  private replay(): boolean {
    if (this.base?.valid) {
      const base = this.base;
      const next = new Map(base.events);
      for (const event of this.log.values()) if (compareStamps(event.hlc, base.hlc) > 0) next.set(event.id, event);
      this.reflected = next;
    } else if (this.logComplete()) {
      this.reflected = new Map(this.log);
    } else {
      return false;
    }
    this.afterProjectionChange();
    return true;
  }

  /** `invalidate_checkpoints_behind`: a checkpoint cut past `stamp` without the event. */
  private invalidateBehind(stamp: HlcStamp, seq: number | null): void {
    const base = this.base;
    if (!base?.valid || compareStamps(base.hlc, stamp) <= 0) return;
    if (seq !== null && seq <= base.remoteSeq) return;
    base.valid = false;
  }

  /**
   * What follows a projection change natively: a book or font the projections
   * no longer name loses its file (tombstoned, which queues the key for relay
   * release); a key they name without a row gets a manifest row. Releasing a
   * file waits for current projections (`release_book_files_inner` and the
   * font cleanup refuse while they are stale), so a stale view releases
   * nothing.
   */
  private afterProjectionChange(): void {
    if (this.stale) return;
    const { referenced } = this.projection();
    for (const [key, row] of this.blobs) {
      if (row.deleted || !/^(bookfile|userfont):/.test(key) || referenced.has(key)) continue;
      this.tombstone(key);
    }
    for (const key of referenced) {
      const row = this.blobs.get(key);
      if (!row) this.blobs.set(key, { bytes: null, sha: null, deleted: false });
      else if (row.deleted) this.blobs.set(key, { bytes: null, sha: null, deleted: false });
    }
  }

  /** `delete_blob_inner` + the release trigger. */
  private tombstone(key: string): void {
    this.blobs.set(key, { bytes: null, sha: null, deleted: true });
    this.blobSync.delete(key);
    this.downloads.delete(key);
    if (!this.released.has(key)) this.released.set(key, ++this.order);
  }

  // ── Blob rows ───────────────────────────────────────────────────────────────

  /** `register_blob_inner`. */
  private registerBlob(key: string, bytes: Uint8Array): void {
    const sha = blobContentDigest(bytes);
    const prior = this.blobs.get(key);
    const live = prior && !prior.deleted ? prior : null;
    const sameContent = live?.sha !== null && live?.sha === sha;
    const priorState = this.blobSync.get(key)?.state;
    this.blobs.set(key, { bytes: bytes.slice(), sha, deleted: false });
    if (!syncRequired(key)) return;
    const settled = priorState === "synced" || priorState === undefined || priorState === "unverified";
    const next: BlobPushState = !(live && sameContent && settled)
      ? "pending"
      : priorState === "synced"
        ? "synced"
        : "unverified";
    this.blobSync.set(key, { state: next, lastError: null, order: ++this.order });
  }

  private liveBytes(key: string): Uint8Array | null {
    const row = this.blobs.get(key);
    return row && !row.deleted && row.bytes ? row.bytes : null;
  }

  /** Rows the outbox, verification and quota queries join (`bo.deleted_at IS
   *  NULL AND bo.storage_uri IS NOT NULL AND bo.sync_required = 1`). */
  private pushable(key: string): boolean {
    return syncRequired(key) && this.liveBytes(key) !== null;
  }

  private setBlobState(keys: string[], state: BlobPushState, error: string | null): void {
    for (const key of keys) this.blobSync.set(key, { state, lastError: error, order: ++this.order });
  }

  private version(key: string): BlobVersion {
    return { key, sha256: this.blobs.get(key)?.sha ?? null };
  }

  /** `holds_version`: an answer applies only to the bytes it was about. */
  private holdsVersion({ key, sha256 }: BlobVersion): boolean {
    const row = this.blobs.get(key);
    return row !== undefined && !row.deleted && row.sha === sha256;
  }

  private settleBlobs(blobs: BlobVersion[], state: BlobPushState, error: string | null): void {
    this.setBlobState(
      blobs.filter((blob) => this.holdsVersion(blob)).map((blob) => blob.key),
      state,
      error,
    );
  }

  /** `blob_download_basis_inner`. */
  private downloadBasis(): BlobDownloadBasis {
    return { account: null, deletions: String(this.blobDeletionsCursorValue) };
  }

  /** `still_missing`: a file that is here is never replaced, and a removed one
   *  comes back only while something names it. */
  private stillMissing(key: string): boolean {
    if (this.liveBytes(key)) return false;
    return !this.blobs.get(key)?.deleted || this.projection().referenced.has(key);
  }

  // ── Remote events ───────────────────────────────────────────────────────────

  /** `insert_event_row_with_seq` for a remote event; true when appended. */
  private insertRemote(event: PlainEvent, seq: number | null): boolean {
    let inserted = false;
    if (!this.log.has(event.id)) {
      const holder = this.stamps.get(stampKey(event.hlc));
      if (holder === undefined) {
        this.log.set(event.id, event);
        this.stamps.set(stampKey(event.hlc), event.id);
        inserted = true;
      }
    }
    if (seq !== null) this.sync.set(event.id, { state: "synced", remoteId: seq, lastError: null });
    return inserted;
  }

  private frontier(): HlcStamp | null {
    let best: HlcStamp | null = null;
    for (const event of this.log.values()) if (!best || compareStamps(event.hlc, best) > 0) best = event.hlc;
    return best;
  }

  // ── The engine's port ───────────────────────────────────────────────────────

  /** Arm a crash: the process dies just before its `calls`-th next store call
   *  (0: the very next one) — what was done before stays, nothing after runs. */
  crashBeforeCall(calls: number): void {
    this.crashAfterCalls = calls;
  }

  /** Take back an armed crash that has not fired. */
  disarmCrash(): void {
    this.crashAfterCalls = null;
  }

  /** Kill the current incarnation: its handle refuses every later call. */
  crash(): void {
    this.incarnation += 1;
    this.crashAfterCalls = null;
  }

  get alive(): number {
    return this.incarnation;
  }

  /** The store as one engine incarnation sees it. */
  handle(): SyncLocalStore {
    const incarnation = this.incarnation;
    const store = this.port();
    const gate = <T extends (...args: never[]) => Promise<unknown>>(fn: T): T =>
      (async (...args: never[]) => {
        if (incarnation !== this.incarnation) throw new ProcessGone();
        if (this.crashAfterCalls !== null) {
          if (this.crashAfterCalls === 0) {
            this.crash();
            throw new ProcessGone();
          }
          this.crashAfterCalls -= 1;
        }
        return fn(...args);
      }) as T;
    const gated = {} as Record<string, unknown>;
    for (const [name, fn] of Object.entries(store)) gated[name] = gate(fn as never);
    // A download session's calls are store calls too.
    const open = gated.openBlobDownload as SyncLocalStore["openBlobDownload"];
    gated.openBlobDownload = async (
      key: string,
      partCount: number,
      version: string | null,
      basis: BlobDownloadBasis,
    ) => {
      const download = await open(key, partCount, version, basis);
      return {
        nextPart: download.nextPart,
        appendPart: gate(download.appendPart as never) as BlobDownload["appendPart"],
        commit: gate(download.commit as never) as BlobDownload["commit"],
      };
    };
    return gated as unknown as SyncLocalStore;
  }

  private port(): SyncLocalStore {
    // Every method is synchronous inside (one SQLite transaction natively),
    // so a crash can only fall between two calls.
    return {
      outboxEvents: async (limit, after) => {
        return this.outboxEvents(limit, after);
      },
      markEventsPushed: async (assigned) => {
        for (const [id, seq] of assigned) {
          const row = this.sync.get(id);
          if (row) this.sync.set(id, { state: "synced", remoteId: seq, lastError: null });
        }
      },
      markEventsFailed: async (ids, error) => {
        for (const id of ids) {
          const row = this.sync.get(id);
          if (row) this.sync.set(id, { ...row, state: "failed", lastError: error });
        }
      },
      applyRemote: async (events, seqs) => {
        return this.applyRemote(events, seqs);
      },
      stageRemote: async (events, seqs) => {
        let appended = 0;
        events.forEach((event, i) => {
          const seq = seqs?.[i] ?? null;
          if (this.insertRemote(event, seq)) {
            this.invalidateBehind(event.hlc, seq);
            appended += 1;
          }
        });
        if (appended > 0) this.stale = true;
        return appended;
      },
      finalizeStaged: async () => {
        if (!this.stale) return;
        if (this.replay()) this.stale = false;
      },
      outboxCounts: async (): Promise<SyncOutboxCounts> => {
        const states = [...this.sync.values()].map((row) => row.state);
        const blobStates = [...this.blobSync].filter(([key]) => this.pushable(key)).map(([, row]) => row.state);
        return {
          events: states.filter((s) => s === "pending" || s === "failed").length,
          blobs: blobStates.filter((s) => s === "pending" || s === "failed").length,
          unverifiedEvents: states.filter((s) => s === "unverified").length,
          unverifiedBlobs: blobStates.filter((s) => s === "unverified").length,
        };
      },
      unverifiedEvents: async (limit) => {
        return [...this.sync]
          .filter(([, row]) => row.state === "unverified")
          .map(([id]) => id)
          .slice(0, limit);
      },
      resolveEvents: async (known, missing) => {
        for (const [id, seq] of known) {
          if (this.sync.get(id)?.state === "unverified")
            this.sync.set(id, { state: "synced", remoteId: seq, lastError: null });
        }
        for (const id of missing) {
          if (this.sync.get(id)?.state === "unverified")
            this.sync.set(id, { state: "pending", remoteId: null, lastError: null });
        }
      },
      assumeEventsMissing: async () => {
        let count = 0;
        for (const [id, row] of this.sync) {
          if (row.state !== "unverified") continue;
          this.sync.set(id, { state: "pending", remoteId: null, lastError: null });
          count += 1;
        }
        return count;
      },
      unverifiedBlobs: async (limit) => {
        return [...this.blobSync]
          .filter(([key, row]) => row.state === "unverified" && this.pushable(key))
          .sort(([, a], [, b]) => a.order - b.order)
          .slice(0, limit)
          .map(([key]) => ({ ...this.version(key), byteSize: this.liveBytes(key)?.length ?? null }));
      },
      resolveBlobs: async (present, absent) => {
        for (const { key } of present.filter((blob) => this.holdsVersion(blob)))
          if (this.blobSync.get(key)?.state === "unverified") this.setBlobState([key], "synced", null);
        for (const key of absent)
          if (this.blobSync.get(key)?.state === "unverified") this.setBlobState([key], "pending", null);
      },
      assumeBlobsMissing: async () => {
        const keys = [...this.blobSync].filter(([key, row]) => row.state === "unverified" && this.pushable(key));
        this.setBlobState(
          keys.map(([key]) => key),
          "pending",
          null,
        );
        return keys.length;
      },
      schemaVersion: async () => {
        return 1;
      },
      maintainCheckpoint: async () => {
        // Local checkpoints only speed up replays; the model replays from the
        // bootstrap base or from empty.
        return null;
      },
      preparePublishCheckpoint: async () => {
        return this.preparePublish();
      },
      markCheckpointPublished: async (id) => {
        const info = this.checkpoints.find((c) => c.id === id);
        if (info) info.published = true;
      },
      restoreBootstrapCheckpoint: async (blobKey) => {
        return this.restoreBootstrap(blobKey);
      },
      backfillStatus: async (): Promise<BackfillStatus | null> => {
        const status = this.backfill;
        return status ? { ...status, complete: status.cursor >= status.frontierSeq } : null;
      },
      backfillEvents: async (events, seqs) => {
        return this.backfillEvents(events, seqs);
      },
      settleBackfill: async () => {
        const status = this.backfill;
        if (!status) return null;
        if (status.cursor < status.frontierSeq) return { ...status, complete: false };
        this.completeBackfill();
        return { ...status, complete: true };
      },
      deviceId: async () => {
        return this.deviceId;
      },
      eventsCursor: async () => {
        return this.cursor ?? 0;
      },
      setEventsCursor: async (next) => {
        this.commitCursor(next);
      },
      outboxBlobs: async (limit) => {
        return [...this.blobSync]
          .filter(([key, row]) => (row.state === "pending" || row.state === "failed") && this.pushable(key))
          .sort(
            ([ka, a], [kb, b]) =>
              Number(kb.startsWith("cover:")) - Number(ka.startsWith("cover:")) || a.order - b.order,
          )
          .slice(0, limit)
          .map(([key]) => this.version(key));
      },
      markBlobsPushed: async (blobs) => {
        this.settleBlobs(blobs, "synced", null);
      },
      markBlobsFailed: async (blobs, error) => {
        this.settleBlobs(blobs, "failed", error);
      },
      markBlobsRejected: async (blobs, error) => {
        this.settleBlobs(blobs, "rejected", error);
      },
      quotaRejectedBlobs: async () => {
        return [...this.blobSync]
          .filter(([key, row]) => row.state === "rejected" && row.lastError === ERR_SYNC_QUOTA && this.pushable(key))
          .sort(
            ([ka, a], [kb, b]) =>
              Number(kb.startsWith("cover:")) - Number(ka.startsWith("cover:")) || a.order - b.order,
          )
          .map(([key]) => ({ key, byteSize: this.liveBytes(key)?.length ?? null }));
      },
      requeueBlobs: async (keys) => {
        this.setBlobState(keys, "pending", null);
      },
      blobInfo: async (key) => {
        const bytes = this.liveBytes(key);
        return bytes ? { byteSize: bytes.length, sha256: blobContentDigest(bytes) } : null;
      },
      readBlobRange: async (key, offset, length, sha256) => {
        const bytes = this.liveBytes(key);
        if (!bytes || (sha256 !== null && sha256 !== blobContentDigest(bytes))) return new Uint8Array(0);
        return bytes.slice(offset, offset + length);
      },
      blobDownloadBasis: async () => {
        return this.downloadBasis();
      },
      openBlobDownload: async (key, partCount, version, basis): Promise<BlobDownload> => {
        // storage/blob_downloads.rs: verified parts persist across attempts
        // (and restarts) for the same part count and version only.
        let staged = this.downloads.get(key);
        if (!staged || staged.partCount !== partCount || staged.version !== version) {
          staged = { partCount, version, parts: [] };
          this.downloads.set(key, staged);
        }
        const session = staged;
        return {
          nextPart: session.parts.length,
          appendPart: async (index, bytes) => {
            if (this.downloads.get(key) !== session) throw new Error(`model: download of ${key} was replaced`);
            if (index !== session.parts.length) throw new Error(`model: part ${index} of ${key} out of order`);
            session.parts.push(bytes.slice());
          },
          commit: async () => {
            if (this.downloads.get(key) !== session) throw new Error(`model: download of ${key} was replaced`);
            if (syncRequired(key) && !this.stillMissing(key)) {
              this.downloads.delete(key);
              return false;
            }
            if (session.parts.length !== session.partCount) throw new Error(`model: ${key} incomplete`);
            const whole = new Uint8Array(session.parts.reduce((sum, part) => sum + part.length, 0));
            let offset = 0;
            for (const part of session.parts) {
              whole.set(part, offset);
              offset += part.length;
            }
            this.downloads.delete(key);
            this.registerBlob(key, whole);
            const now = this.downloadBasis();
            const relayUnchanged = now.account === basis.account && now.deletions === basis.deletions;
            if (syncRequired(key)) this.setBlobState([key], relayUnchanged ? "synced" : "unverified", null);
            return true;
          },
        };
      },
      releasedBlobs: async (limit) => {
        return this.releasedBlobs(limit);
      },
      markBlobsReleased: async (keys) => {
        for (const key of keys) this.released.delete(key);
      },
      applyBlobDeletions: async (keys, missed, cursor) => {
        const all = [...this.blobs.keys()].filter((key) => this.heldOnRelay(key));
        this.blobDeletionsCursorValue = cursor;
        return this.settleRelayDeletions(missed ? all : keys);
      },
      blobDeletionsCursor: async () => {
        return this.blobDeletionsCursorValue;
      },
      async touch() {},
    };
  }

  // ── sync_outbox_events_inner ────────────────────────────────────────────────

  private outboxEvents(limit: number, after?: HlcStamp): PlainEvent[] {
    const { books } = this.projection();
    // A live file-backed book whose import is unconfirmed and whose file is
    // not `synced` holds its import and its book-scoped events.
    const waiting = new Set<string>();
    for (const [id, row] of this.sync) {
      const event = this.log.get(id);
      if (!event || event.type !== "book.imported" || row.state === "synced") continue;
      const bookId = (event.payload as { bookId: string }).bookId;
      const book = books.get(bookId);
      if (!book || book.virtual) continue;
      if (this.blobSync.get(`bookfile:${bookId}`)?.state !== "synced") waiting.add(bookId);
    }
    return [...this.sync]
      .filter(([, row]) => row.state === "pending" || row.state === "failed")
      .map(([id]) => this.log.get(id))
      .filter((event): event is PlainEvent => event !== undefined)
      .filter((event) => !waiting.has((event.payload as { bookId?: string }).bookId ?? ""))
      .filter((event) => !after || compareStamps(event.hlc, after) > 0)
      .sort(byStamp)
      .slice(0, limit);
  }

  // ── apply_remote_events_inner ───────────────────────────────────────────────

  private applyRemote(events: PlainEvent[], seqs?: number[]): MergeReport {
    if (seqs && seqs.length !== events.length) throw new Error("apply_remote_events: events and seqs differ in length");
    const horizon = this.frontier();
    const fresh: PlainEvent[] = [];
    events.forEach((event, i) => {
      const seq = seqs?.[i] ?? null;
      if (this.insertRemote(event, seq)) {
        this.invalidateBehind(event.hlc, seq);
        fresh.push(event);
      }
    });
    const report: MergeReport = { appended: fresh.length, applied: 0, replayed: false };
    if (fresh.length === 0) return report;
    fresh.sort(byStamp);
    const extends_ = horizon === null || compareStamps(fresh[0].hlc, horizon) > 0;
    if (extends_) {
      if (!this.stale) this.applyInto(fresh);
      report.applied = fresh.length;
    } else if (this.replay()) {
      this.stale = false;
      report.replayed = true;
    } else {
      this.stale = true;
      report.deferred = true;
    }
    return report;
  }

  // ── Cursor ──────────────────────────────────────────────────────────────────

  private commitCursor(next: number): void {
    if (this.cursor !== null && this.cursorPosition(next) < this.cursorPosition(this.cursor)) {
      this.violations.push(`${this.deviceId}: pull cursor moved back from ${this.cursor} to ${next}`);
    }
    this.cursor = next;
    this.cursorHistory.push(next);
  }

  get pullCursor(): number {
    return this.cursor ?? 0;
  }

  get backfillOpen(): boolean {
    return this.backfill !== null;
  }

  // ── Checkpoints ─────────────────────────────────────────────────────────────

  /** `create_publish_checkpoint`. */
  private preparePublish(): CheckpointInfo {
    const refuse = (why: string) => {
      throw new AppError(ERR_SYNC_CHECKPOINT_PRECONDITION, why);
    };
    if (!this.logComplete()) refuse("the log is still backfilling");
    if (this.stale) refuse("projections are stale");
    if ([...this.sync.values()].some((row) => row.state !== "synced")) refuse("unconfirmed events");
    if (this.cursor === null) refuse("no pull cursor yet");
    const cursor = this.cursor as number;
    const maxConfirmed = Math.max(0, ...[...this.sync.values()].map((row) => row.remoteId ?? 0));
    if (maxConfirmed > cursor) refuse("events were pushed after the last pull");
    const hlc = this.frontier();
    if (!hlc) refuse("the log is empty");
    const frontierHlc = hlc as HlcStamp;
    const file: CheckpointFile = { frontierSeq: cursor, hlc: frontierHlc, events: [...this.reflected.values()] };
    const bytes = new TextEncoder().encode(JSON.stringify(file));
    const blobKey = `snapshot:v1:${this.deviceId}:${frontierHlc.wallMs}-${frontierHlc.counter}`;
    this.blobs.set(blobKey, { bytes, sha: blobContentDigest(bytes), deleted: false });
    const info: CheckpointInfo = {
      id: this.checkpoints.length + 1,
      blobKey,
      schemaVersion: 1,
      hlc: frontierHlc,
      remoteSeq: cursor,
      eventCount: file.events.length,
      byteSize: bytes.length,
      origin: "publish",
      published: false,
      createdAt: new Date(0).toISOString(),
    };
    this.checkpoints.push(info);
    return info;
  }

  /** `restore_bootstrap_checkpoint`. */
  private restoreBootstrap(blobKey: string): CheckpointInfo {
    for (const id of this.log.keys()) {
      const state = this.sync.get(id)?.state;
      if (state !== "pending" && state !== "failed") {
        throw new AppError(ERR_SYNC_CHECKPOINT_PRECONDITION, "the local log holds confirmed history");
      }
    }
    const bytes = this.liveBytes(blobKey);
    if (!bytes) throw new AppError(ERR_SYNC_CHECKPOINT_MISMATCH, `snapshot blob ${blobKey} has no local bytes`);
    const file = JSON.parse(new TextDecoder().decode(bytes)) as CheckpointFile;
    this.cursor = file.frontierSeq;
    this.cursorHistory.push(file.frontierSeq);
    this.backfill = { frontierSeq: file.frontierSeq, cursor: 0 };
    this.base = {
      hlc: file.hlc,
      remoteSeq: file.frontierSeq,
      events: new Map(file.events.map((event) => [event.id, event])),
      valid: true,
    };
    this.stale = false;
    this.reflected = new Map(this.base.events);
    const local = [...this.log.values()].sort(byStamp);
    if (local.length > 0 && compareStamps(local[0].hlc, file.hlc) <= 0) {
      // A local event behind the frontier: the checkpoint cannot be the base;
      // the projections wait for the backfill and replay from empty.
      this.base.valid = false;
      this.stale = true;
    } else {
      this.applyInto(local);
    }
    this.afterProjectionChange();
    const info: CheckpointInfo = {
      id: this.checkpoints.length + 1,
      blobKey,
      schemaVersion: 1,
      hlc: file.hlc,
      remoteSeq: file.frontierSeq,
      eventCount: file.events.length,
      byteSize: bytes.length,
      origin: "bootstrap",
      published: true,
      createdAt: new Date(0).toISOString(),
    };
    this.checkpoints.push(info);
    return info;
  }

  /** `backfill_remote_events`. */
  private backfillEvents(events: PlainEvent[], seqs: number[]) {
    if (events.length !== seqs.length) throw new Error("backfill: events and seqs differ in length");
    const status = this.backfill;
    if (!status) throw new AppError(ERR_SYNC_CHECKPOINT_PRECONDITION, "no backfill is open on this device");
    let appended = 0;
    let cursor = status.cursor;
    events.forEach((event, i) => {
      if (seqs[i] > status.frontierSeq) {
        throw new AppError(ERR_SYNC_CHECKPOINT_PRECONDITION, `backfill seq ${seqs[i]} past the frontier`);
      }
      // Already reflected by the checkpoint: logged, never applied.
      if (this.insertRemote(event, seqs[i])) appended += 1;
      cursor = Math.max(cursor, seqs[i]);
    });
    status.cursor = cursor;
    const complete = cursor >= status.frontierSeq;
    let replayed = false;
    if (complete) replayed = this.completeBackfill();
    return { appended, cursor, complete, replayed };
  }

  private completeBackfill(): boolean {
    this.backfill = null;
    if (this.stale && this.replay()) {
      this.stale = false;
      return true;
    }
    return false;
  }

  // ── blob_reclaim.rs ─────────────────────────────────────────────────────────

  private projectionsIncomplete(): boolean {
    return this.stale;
  }

  private releasedBlobs(limit: number): string[] {
    if (this.projectionsIncomplete()) return [];
    const { referenced } = this.projection();
    const out: string[] = [];
    for (const [key] of [...this.released].sort(([, a], [, b]) => a - b)) {
      const row = this.blobs.get(key);
      if ((row && !row.deleted) || referenced.has(key)) {
        this.released.delete(key);
      } else if (out.length < limit) {
        out.push(key);
      }
    }
    return out;
  }

  /** `HELD_ON_RELAY_SQL` for one key. */
  private heldOnRelay(key: string): boolean {
    if (!this.pushable(key)) return false;
    const row = this.blobSync.get(key);
    if (!row) return false;
    return (
      row.state === "synced" ||
      row.state === "unverified" ||
      (row.state === "rejected" && row.lastError !== ERR_SYNC_FILE_TOO_LARGE)
    );
  }

  private settleRelayDeletions(keys: string[]): number {
    const stale = this.projectionsIncomplete();
    const { referenced } = this.projection();
    let reverified = 0;
    for (const key of keys) {
      if (!this.heldOnRelay(key)) continue;
      if (stale || referenced.has(key)) {
        this.setBlobState([key], "unverified", null);
        reverified += 1;
      } else {
        this.blobSync.delete(key);
      }
    }
    return reverified;
  }

  // ── What a suite reads ──────────────────────────────────────────────────────

  syncState(id: string): PushState | undefined {
    return this.sync.get(id)?.state;
  }

  blobState(key: string): BlobPushState | undefined {
    return this.blobSync.get(key)?.state;
  }

  /** Bytes this device holds for `key` (null: none, or a manifest row). */
  bytesOf(key: string): Uint8Array | null {
    return this.liveBytes(key);
  }
}
