/**
 * Shared fixtures for the sync suites (`sync-engine.test.ts`,
 * `transport-feed.test.ts`): a fake device (local store + recording), a fake
 * relay (numbered mailbox + blob shelf), and the tiny KDF/test key. Extracted
 * so the plugin-transport suite exercises the REAL engine against the REAL
 * feed adapter with the same two-device harness the relay path is proven on.
 */
import {
  AppError,
  ERR_SYNC_CHECKPOINT_PRECONDITION,
  ERR_SYNC_QUOTA,
  SYNC_MAX_EVENT_BYTES,
  type HlcStamp,
  type SnapshotMeta,
} from "@read-aware/core";
import { deriveMasterKey, sealEvent, type PlainEvent } from "../sync-envelope";
import { RelayError } from "./relay-client";
import {
  createSyncEngine,
  type BackfillStatus,
  type BlobDownloadBasis,
  type BlobVersion,
  type CheckpointInfo,
  type MergeReport,
  type SyncCycleProgress,
  type SyncLocalStore,
  type SyncRelayApi,
} from "./sync-engine";

/** The fake device's checkpoint file: its applied events, as JSON. */
type FakeSnapshotFile = { frontierSeq: number; hlc: HlcStamp; events: PlainEvent[] };

export const TEST_KDF = { algo: "argon2id", t: 1, m: 16, p: 1 } as const;
export const testMasterKey = deriveMasterKey("同一个口令", "c2FsdHNhbHRzYWx0c2FsdA==", TEST_KDF);

export function plain(id: string, wallMs: number, deviceId: string, text: string): PlainEvent {
  return {
    id,
    type: "highlight.created",
    hlc: { wallMs, counter: 0, deviceId },
    payload: { highlightId: id, bookId: "b1", text },
  };
}

/** A content digest stand-in: FNV-1a over the bytes. */
function digest(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return `${bytes.length}:${hash.toString(16)}`;
}

function compareStamps(a: HlcStamp, b: HlcStamp): number {
  if (a.wallMs !== b.wallMs) return a.wallMs - b.wallMs;
  if (a.counter !== b.counter) return a.counter - b.counter;
  return a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0;
}

/** A fake device: outbox + applied log + blob shelf, with recording. */
export function fakeDevice() {
  const outbox: PlainEvent[] = [];
  const failed = new Map<string, string>();
  const applied: PlainEvent[] = [];
  const observed: HlcStamp[] = [];
  const blobs = new Map<string, Uint8Array>();
  const blobOutbox = new Set<string>();
  const blobStates = new Map<string, string>();
  let cursor = 0;
  const knownIds = new Set<string>();
  const staged: PlainEvent[] = [];
  // Bookkeeping the engine's verify phase settles: ids/keys whose mailbox
  // status is unknown, and the seq the relay confirmed per event.
  const unverified = new Set<string>();
  const unverifiedBlobs = new Map<string, number | null>();
  const remoteIds = new Map<string, number>();
  // Checkpoints, reduced to what the engine observes: a registry of cut
  // checkpoints (files are JSON blobs on the shelf) and the backfill window.
  const checkpoints: CheckpointInfo[] = [];
  let backfill: BackfillStatus | null = null;
  // Relay-space reclamation (blob-reclaim.ts): the keys this device released
  // (the native intent queue), the keys its projections still name, and its
  // position in the relay's deletion feed.
  const releasedKeys = new Set<string>();
  const referenced = new Set<string>();
  let blobDeletionsCursor = 0;
  /** The bytes a blob holds, as an answer from the relay names them. */
  const versionOf = (key: string): BlobVersion => {
    const bytes = blobs.get(key);
    return { key, sha256: bytes ? digest(bytes) : null };
  };
  /** An answer about bytes since replaced changes nothing (`sync_settle_blobs_inner`). */
  const current = (answered: BlobVersion[]) =>
    answered.filter(({ key, sha256 }) => blobs.has(key) && versionOf(key).sha256 === sha256).map(({ key }) => key);
  const downloadBasis = (): BlobDownloadBasis => ({ account: null, deletions: String(blobDeletionsCursor) });
  const settleSeqs = (events: PlainEvent[], seqs?: number[]) => {
    if (!seqs) return;
    events.forEach((event, i) => {
      remoteIds.set(event.id, seqs[i]);
      unverified.delete(event.id);
      const at = outbox.findIndex((e) => e.id === event.id);
      if (at >= 0) outbox.splice(at, 1);
    });
  };
  const frontierOf = (events: PlainEvent[]): HlcStamp =>
    events.reduce<HlcStamp>((best, e) => (e.hlc.wallMs > best.wallMs ? e.hlc : best), {
      wallMs: 0,
      counter: 0,
      deviceId: "none",
    });
  // Test control: make applyRemote report the replay fallback (events behind
  // the local frontier), which is what flips the pull loop into staging.
  const controls = {
    replayOnApply: false,
    applyCalls: 0,
    stageCalls: 0,
    finalizeCalls: 0,
    schemaVersion: 1,
    deviceId: "device-fake",
    checkpointDue: false,
    /** Every ranged read an upload made. */
    rangeReads: [] as Array<{ key: string; offset: number; length: number }>,
  };
  /** Staged chunked downloads, kept across attempts like the native ones. */
  const downloads = new Map<string, { partCount: number; version: string | null; parts: Uint8Array[] }>();

  const store: SyncLocalStore = {
    async outboxEvents(limit, after) {
      // HLC order, paged by stamp — the native query's contract.
      return [...outbox]
        .sort((a, b) => compareStamps(a.hlc, b.hlc))
        .filter((event) => !after || compareStamps(event.hlc, after) > 0)
        .slice(0, limit);
    },
    async markEventsPushed(assigned) {
      for (const [id] of assigned) {
        const at = outbox.findIndex((e) => e.id === id);
        if (at >= 0) outbox.splice(at, 1);
        failed.delete(id);
      }
    },
    async markEventsFailed(ids, error) {
      for (const id of ids) failed.set(id, error);
    },
    async applyRemote(events, seqs): Promise<MergeReport> {
      controls.applyCalls += 1;
      let appended = 0;
      for (const event of events) {
        if (knownIds.has(event.id)) continue;
        knownIds.add(event.id);
        applied.push(event);
        appended += 1;
      }
      settleSeqs(events, seqs);
      return { appended, applied: appended, replayed: controls.replayOnApply };
    },
    async stageRemote(events, seqs) {
      controls.stageCalls += 1;
      let appended = 0;
      for (const event of events) {
        if (knownIds.has(event.id)) continue;
        knownIds.add(event.id);
        staged.push(event);
        appended += 1;
      }
      settleSeqs(events, seqs);
      return appended;
    },
    async outboxCounts() {
      return {
        events: outbox.length,
        blobs: blobOutbox.size,
        unverifiedEvents: unverified.size,
        unverifiedBlobs: unverifiedBlobs.size,
      };
    },
    async unverifiedEvents(limit) {
      return [...unverified].slice(0, limit);
    },
    async resolveEvents(known, missing) {
      for (const [id, seq] of known) {
        unverified.delete(id);
        remoteIds.set(id, seq);
      }
      for (const id of missing) {
        unverified.delete(id);
        const event = applied.find((e) => e.id === id);
        if (event && !outbox.some((e) => e.id === id)) outbox.push(event);
      }
    },
    async assumeEventsMissing() {
      const ids = [...unverified];
      await store.resolveEvents([], ids);
      return ids.length;
    },
    async unverifiedBlobs(limit) {
      return [...unverifiedBlobs].slice(0, limit).map(([key, byteSize]) => ({ ...versionOf(key), byteSize }));
    },
    async resolveBlobs(present, absent) {
      for (const k of current(present)) {
        unverifiedBlobs.delete(k);
        blobStates.set(k, "synced");
      }
      for (const k of absent) {
        unverifiedBlobs.delete(k);
        blobOutbox.add(k);
      }
    },
    async assumeBlobsMissing() {
      const keys = [...unverifiedBlobs.keys()];
      await store.resolveBlobs([], keys);
      return keys.length;
    },
    async schemaVersion() {
      return controls.schemaVersion;
    },
    async maintainCheckpoint() {
      if (!controls.checkpointDue) return null;
      controls.checkpointDue = false;
      const info: CheckpointInfo = {
        id: checkpoints.length + 1,
        blobKey: `snapshot:v${controls.schemaVersion}:${controls.deviceId}:local-${checkpoints.length + 1}`,
        schemaVersion: controls.schemaVersion,
        hlc: frontierOf(applied),
        remoteSeq: cursor,
        eventCount: applied.length,
        byteSize: 0,
        origin: "local",
        published: false,
        createdAt: new Date(0).toISOString(),
      };
      checkpoints.push(info);
      return info;
    },
    async preparePublishCheckpoint() {
      if (outbox.length > 0 || unverified.size > 0 || backfill !== null) {
        throw new AppError(ERR_SYNC_CHECKPOINT_PRECONDITION, "not mailbox-exact");
      }
      const file: FakeSnapshotFile = { frontierSeq: cursor, hlc: frontierOf(applied), events: [...applied] };
      const bytes = new TextEncoder().encode(JSON.stringify(file));
      const blobKey = `snapshot:v${controls.schemaVersion}:${controls.deviceId}:${cursor}`;
      blobs.set(blobKey, bytes);
      const info: CheckpointInfo = {
        id: checkpoints.length + 1,
        blobKey,
        schemaVersion: controls.schemaVersion,
        hlc: file.hlc,
        remoteSeq: cursor,
        eventCount: applied.length,
        byteSize: bytes.length,
        origin: "publish",
        published: false,
        createdAt: new Date(0).toISOString(),
      };
      checkpoints.push(info);
      return info;
    },
    async markCheckpointPublished(id) {
      const info = checkpoints.find((c) => c.id === id);
      if (info) info.published = true;
    },
    async restoreBootstrapCheckpoint(blobKey) {
      // Only unconfirmed local history may sit on top of a restore.
      const unconfirmed = new Set(outbox.map((e) => e.id));
      if ([...knownIds].some((id) => !unconfirmed.has(id))) {
        throw new AppError(ERR_SYNC_CHECKPOINT_PRECONDITION, "confirmed history");
      }
      const bytes = blobs.get(blobKey);
      if (!bytes) throw new Error(`no local bytes for ${blobKey}`);
      const file = JSON.parse(new TextDecoder().decode(bytes)) as FakeSnapshotFile;
      const local = applied.splice(0, applied.length);
      applied.push(...file.events, ...local);
      cursor = file.frontierSeq;
      backfill = { frontierSeq: file.frontierSeq, cursor: 0, complete: false };
      const info: CheckpointInfo = {
        id: checkpoints.length + 1,
        blobKey,
        schemaVersion: controls.schemaVersion,
        hlc: file.hlc,
        remoteSeq: file.frontierSeq,
        eventCount: file.events.length,
        byteSize: bytes.length,
        origin: "bootstrap",
        published: true,
        createdAt: new Date(0).toISOString(),
      };
      checkpoints.push(info);
      return info;
    },
    async backfillStatus() {
      return backfill && !backfill.complete ? { ...backfill } : null;
    },
    async backfillEvents(events, seqs) {
      if (!backfill) throw new AppError(ERR_SYNC_CHECKPOINT_PRECONDITION, "no backfill open");
      let appended = 0;
      events.forEach((event, i) => {
        if (!knownIds.has(event.id)) {
          knownIds.add(event.id);
          appended += 1;
        }
        remoteIds.set(event.id, seqs[i]);
        backfill!.cursor = Math.max(backfill!.cursor, seqs[i]);
      });
      backfill.complete = backfill.cursor >= backfill.frontierSeq;
      return { appended, cursor: backfill.cursor, complete: backfill.complete, replayed: false };
    },
    async settleBackfill() {
      if (!backfill) return null;
      backfill.complete = backfill.cursor >= backfill.frontierSeq;
      return { ...backfill };
    },
    async deviceId() {
      return controls.deviceId;
    },
    async finalizeStaged() {
      controls.finalizeCalls += 1;
      if (staged.length > 0) {
        applied.push(...staged);
        staged.length = 0;
      }
    },
    async eventsCursor() {
      return cursor;
    },
    async setEventsCursor(next) {
      cursor = next;
    },
    async outboxBlobs(limit) {
      return [...blobOutbox].slice(0, limit).map(versionOf);
    },
    async markBlobsPushed(answered) {
      for (const k of current(answered)) {
        blobOutbox.delete(k);
        blobStates.set(k, "synced");
      }
    },
    async markBlobsFailed(answered, error) {
      for (const k of current(answered)) {
        blobStates.set(k, `failed: ${error}`);
      }
    },
    async markBlobsRejected(answered, error) {
      for (const k of current(answered)) {
        blobOutbox.delete(k);
        blobStates.set(k, `rejected: ${error}`);
      }
    },
    async quotaRejectedBlobs() {
      // Outbox order: covers first, then insertion order.
      return [...blobStates]
        .filter(([k, state]) => state === `rejected: ${ERR_SYNC_QUOTA}` && blobs.has(k))
        .sort(([a], [b]) => Number(b.startsWith("cover:")) - Number(a.startsWith("cover:")))
        .map(([k]) => ({ key: k, byteSize: blobs.get(k)!.length }));
    },
    async requeueBlobs(keys) {
      for (const k of keys) {
        blobOutbox.add(k);
        blobStates.set(k, "pending");
      }
    },
    async blobInfo(k) {
      const bytes = blobs.get(k);
      return bytes ? { byteSize: bytes.length, sha256: digest(bytes) } : null;
    },
    async readBlobRange(k, offset, length, sha256) {
      controls.rangeReads.push({ key: k, offset, length });
      const bytes = blobs.get(k);
      if (!bytes || (sha256 !== null && sha256 !== digest(bytes))) return new Uint8Array(0);
      return bytes.slice(offset, offset + length);
    },
    async blobDownloadBasis() {
      return downloadBasis();
    },
    async openBlobDownload(k, partCount, version, basis) {
      // Mirrors the native staging (storage/blob_downloads.rs): verified
      // parts persist across attempts for the same part count and version,
      // and a commit lands bytes the relay is known to hold, unless they are
      // no longer missing here.
      let staged = downloads.get(k);
      if (!staged || staged.partCount !== partCount || staged.version !== version) {
        staged = { partCount, version, parts: [] };
        downloads.set(k, staged);
      }
      const session = staged;
      return {
        nextPart: session.parts.length,
        async appendPart(index: number, bytes: Uint8Array) {
          if (index !== session.parts.length) throw new Error(`part ${index} out of order`);
          session.parts.push(bytes);
        },
        async commit() {
          const derived = k.startsWith("snapshot:");
          if (!derived && (blobs.has(k) || (releasedKeys.has(k) && !referenced.has(k)))) {
            downloads.delete(k);
            return false;
          }
          if (session.parts.length !== session.partCount) throw new Error("incomplete download");
          const total = session.parts.reduce((sum, c) => sum + c.length, 0);
          const joined = new Uint8Array(total);
          let offset = 0;
          for (const c of session.parts) {
            joined.set(c, offset);
            offset += c.length;
          }
          downloads.delete(k);
          blobs.set(k, joined);
          blobOutbox.delete(k);
          if (derived) return true;
          if (downloadBasis().deletions === basis.deletions) blobStates.set(k, "synced");
          else unverifiedBlobs.set(k, joined.length);
          return true;
        },
      };
    },
    async releasedBlobs(limit) {
      // Mirrors the native pass: a key named again, or live here again, is no
      // longer this device's to release, and leaves the queue.
      for (const k of [...releasedKeys]) if (referenced.has(k) || blobs.has(k)) releasedKeys.delete(k);
      return [...releasedKeys].slice(0, limit);
    },
    async markBlobsReleased(keys) {
      for (const k of keys) releasedKeys.delete(k);
    },
    async applyBlobDeletions(keys, missed, nextCursor) {
      blobDeletionsCursor = nextCursor;
      const held = () => [...blobs.keys()].filter((k) => blobStates.get(k) === "synced" || unverifiedBlobs.has(k));
      let reverified = 0;
      for (const k of missed ? held() : keys) {
        const bytes = blobs.get(k);
        const state = blobStates.get(k);
        if (!bytes || blobOutbox.has(k)) continue;
        if (state !== "synced" && !unverifiedBlobs.has(k) && !state?.startsWith("rejected")) continue;
        if (state === "rejected: sync/file-too-large") continue;
        blobStates.delete(k);
        if (referenced.has(k)) {
          unverifiedBlobs.set(k, bytes.length);
          reverified += 1;
        } else {
          unverifiedBlobs.delete(k);
        }
      }
      return reverified;
    },
    async blobDeletionsCursor() {
      return blobDeletionsCursor;
    },
    async touch() {},
  };

  return {
    store,
    outbox,
    failed,
    applied,
    observed,
    blobs,
    blobOutbox,
    blobStates,
    commitLocal(event: PlainEvent) {
      knownIds.add(event.id);
      applied.push(event);
      outbox.push(event);
    },
    /** Simulate an account adoption: every event and blob becomes unverified. */
    adoptOtherAccount() {
      for (const event of applied) unverified.add(event.id);
      outbox.length = 0;
      for (const [k, bytes] of blobs) {
        if (!k.startsWith("snapshot:")) unverifiedBlobs.set(k, bytes.length);
      }
      blobOutbox.clear();
      cursor = 0;
    },
    unverified,
    unverifiedBlobs,
    remoteIds,
    checkpoints,
    backfillState: () => backfill,
    knownIds,
    putLocalBlob(key: string, bytes: Uint8Array) {
      blobs.set(key, bytes);
      blobOutbox.add(key);
    },
    /** The projections name `key` (an import, a chosen cover, a font). */
    reference(key: string) {
      referenced.add(key);
    },
    /** The native release: the projections dropped `key`, so its bytes and
     *  bookkeeping go and the key joins the remote-release queue. */
    releaseBlob(key: string) {
      referenced.delete(key);
      blobs.delete(key);
      blobOutbox.delete(key);
      blobStates.delete(key);
      unverifiedBlobs.delete(key);
      releasedKeys.add(key);
    },
    releasedKeys,
    referenced,
    blobDeletionsCursorValue: () => blobDeletionsCursor,
    cursorValue: () => cursor,
    staged,
    controls,
    downloads,
  };
}

/** The relay reduced to its essence: a numbered mailbox + a blob shelf. */
/** The relay's blob key shape and batch cap (apps/relay/src/router.ts,
 *  `BLOB_KEY_SHAPE`; ports.ts `maxBatch`). sync-relay-contract.test.ts holds
 *  this fake to what the relay answers. */
const RELAY_BLOB_KEY_SHAPE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,255}$/;
const RELAY_MAX_BATCH = 500;

export function fakeRelay(): SyncRelayApi & {
  count(): number;
  failNextPush?: boolean;
  shelf: Map<string, Uint8Array>;
  snapshots: Map<number, SnapshotMeta>;
  calls: { have: number; head: number; pull: number; staged: number };
  /** The version each chunked blob's descriptor names (null: in place). */
  versions: Map<string, string | null>;
  deletions: Array<{ seq: number; key: string }>;
  /** Drop the feed's oldest rows, as the relay's cap does. */
  pruneDeletions(count: number): void;
} {
  const rows: Array<{ seq: number; sealed: ReturnType<typeof sealEvent> }> = [];
  const byId = new Map<string, number>();
  const shelf = new Map<string, Uint8Array>();
  const snapshots = new Map<number, SnapshotMeta>();
  const calls = { have: 0, head: 0, pull: 0, staged: 0 };
  // Versions, as the relay stores them: an upload's parts at
  // `key#upload#i`, untagged parts in place at `key#i`, and the version each
  // descriptor names.
  const versions = new Map<string, string | null>();
  const partKey = (key: string, index: number, upload: string | null | undefined) =>
    upload == null ? `${key}#${index}` : `${key}#${upload}#${index}`;
  const committedPartKey = (key: string, index: number) => partKey(key, index, versions.get(key) ?? null);
  /** Remove every part of `key` but those of `keep` (the in-place layout when null). */
  const sweepParts = (key: string, keep?: { upload: string | null; parts: number }) => {
    const kept = new Set(keep ? Array.from({ length: keep.parts }, (_, i) => partKey(key, i, keep.upload)) : []);
    for (const name of [...shelf.keys()]) {
      if (name.startsWith(`${key}#`) && !kept.has(name)) shelf.delete(name);
    }
  };
  // The relay's deletion feed: one row per key, renumbered on every delete.
  const deletions: Array<{ seq: number; key: string }> = [];
  let deletionSeq = 0;
  let prunedThrough = 0;
  const api = {
    failNextPush: false,
    shelf,
    snapshots,
    calls,
    versions,
    deletions,
    pruneDeletions(count: number) {
      for (const pruned of deletions.splice(0, count)) prunedThrough = Math.max(prunedThrough, pruned.seq);
    },
    count: () => rows.length,
    async pushEvents(events: ReturnType<typeof sealEvent>[]) {
      if (api.failNextPush) {
        api.failNextPush = false;
        throw new Error("relay 503");
      }
      if (events.length > RELAY_MAX_BATCH) {
        throw new RelayError(413, `batch exceeds ${RELAY_MAX_BATCH} events`, "relay/batch-too-large");
      }
      // The real relay's door: one record over the limit refuses the batch.
      if (events.some((event) => JSON.stringify(event).length > SYNC_MAX_EVENT_BYTES)) {
        throw new RelayError(413, `event exceeds ${SYNC_MAX_EVENT_BYTES} bytes`, "relay/event-too-large");
      }
      const seqs: Record<string, number> = {};
      for (const sealed of events) {
        let seq = byId.get(sealed.id);
        if (seq === undefined) {
          seq = rows.length + 1;
          rows.push({ seq, sealed });
          byId.set(sealed.id, seq);
        }
        seqs[sealed.id] = seq;
      }
      return seqs;
    },
    async pullEvents(after: number, limit: number) {
      calls.pull += 1;
      const page = rows.filter((r) => r.seq > after).slice(0, limit);
      return {
        events: page.map((r) => r.sealed),
        seqs: page.map((r) => r.seq),
        next: page.length ? page[page.length - 1].seq : after,
      };
    },
    async haveEvents(ids: string[]) {
      calls.have += 1;
      const seqs: Record<string, number> = {};
      for (const id of ids) {
        const seq = byId.get(id);
        if (seq !== undefined) seqs[id] = seq;
      }
      return seqs;
    },
    async headBlob(key: string) {
      calls.head += 1;
      const main = shelf.get(key);
      if (!main) return null;
      if (main.length === 5 && main[0] === 2) {
        const parts = new DataView(main.buffer, main.byteOffset).getUint32(1, false);
        let bytes = 0;
        for (let i = 0; i < parts; i += 1) {
          const part = shelf.get(committedPartKey(key, i));
          if (!part) return null;
          bytes += part.length;
        }
        return { bytes, parts };
      }
      return { bytes: main.length, parts: 0 };
    },
    async latestSnapshot(schemaVersion: number) {
      return snapshots.get(schemaVersion) ?? null;
    },
    async publishSnapshot(meta: Omit<SnapshotMeta, "createdAt">) {
      // The relay publishes only over an uploaded blob, at a frontier its
      // mailbox reached.
      if (!shelf.has(meta.blobKey) || meta.frontierSeq > rows.length) return "conflict" as const;
      const existing = snapshots.get(meta.schemaVersion);
      if (existing && existing.frontierSeq >= meta.frontierSeq && existing.blobKey !== meta.blobKey) {
        return "conflict" as const;
      }
      if (existing && existing.blobKey !== meta.blobKey) {
        shelf.delete(existing.blobKey);
        sweepParts(existing.blobKey);
        versions.delete(existing.blobKey);
      }
      snapshots.set(meta.schemaVersion, { ...meta, createdAt: new Date(0).toISOString() });
      return "published" as const;
    },
    async deleteBlob(key: string, options?: { frontierSeq?: number }) {
      if (options?.frontierSeq !== undefined && rows.length > options.frontierSeq) {
        throw new RelayError(409, "the mailbox has events this deletion has not seen", "relay/conflict");
      }
      // Only a key the relay held enters the feed.
      const held = shelf.delete(key) || [...shelf.keys()].some((name) => name.startsWith(`${key}#`));
      sweepParts(key);
      versions.delete(key);
      if (!held) return;
      const at = deletions.findIndex((d) => d.key === key);
      if (at >= 0) deletions.splice(at, 1);
      deletionSeq += 1;
      deletions.push({ seq: deletionSeq, key });
    },
    async blobDeletionsAfter(after: number, limit: number) {
      const page = deletions.filter((d) => d.seq > after).slice(0, limit);
      return { keys: page.map((d) => d.key), next: page.length ? page[page.length - 1].seq : after, prunedThrough };
    },
    async putBlob(key: string, bytes: Uint8Array) {
      if (!RELAY_BLOB_KEY_SHAPE.test(key)) throw new RelayError(400, "malformed blob key", "relay/bad-request");
      if (bytes.length === 0) throw new RelayError(400, "empty blob body", "relay/bad-request");
      shelf.set(key, bytes);
      versions.delete(key);
      sweepParts(key);
    },
    async getBlob(key: string) {
      return shelf.get(key) ?? null;
    },
    /** What the account's objects hold (descriptors aside); unmetered. */
    async blobQuota() {
      let usedBytes = 0;
      for (const bytes of shelf.values()) if (!(bytes.length === 5 && bytes[0] === 2)) usedBytes += bytes.length;
      return { usedBytes, maxBytes: null };
    },
    async getBlobVersioned(key: string) {
      const bytes = shelf.get(key);
      if (!bytes) return null;
      const chunked = bytes.length === 5 && bytes[0] === 2;
      return { bytes, version: chunked ? (versions.get(key) ?? "untagged") : null };
    },
    // Chunked transport, faked the way the relay implements it: parts stage
    // in their upload's own run (in place without one), the staging status
    // counts the upload's parts from 0, and a commit verifies the run, swaps
    // in the [2][partCount u32be] descriptor naming it, then sweeps every
    // other version's parts.
    async putBlobPart(key: string, index: number, _parts: number, bytes: Uint8Array, upload?: string) {
      shelf.set(partKey(key, index, upload), bytes);
    },
    async stagedBlobParts(key: string, parts: number, upload: string) {
      calls.staged += 1;
      let staged = 0;
      while (staged < parts && shelf.has(partKey(key, staged, upload))) staged += 1;
      return staged;
    },
    async commitBlob(key: string, parts: number, upload?: string) {
      for (let i = 0; i < parts; i += 1) {
        if (!shelf.has(partKey(key, i, upload))) {
          throw new RelayError(400, `missing staged part ${i}`, "relay/blob-parts-missing");
        }
      }
      const descriptor = new Uint8Array(5);
      descriptor[0] = 2;
      new DataView(descriptor.buffer).setUint32(1, parts, false);
      shelf.set(key, descriptor);
      versions.set(key, upload ?? null);
      sweepParts(key, { upload: upload ?? null, parts });
    },
    /** `version` pins a read ("untagged": the in-place layout); without
     *  it, the version committed now. */
    async getBlobPart(key: string, index: number, version?: string) {
      const name =
        version === undefined
          ? committedPartKey(key, index)
          : partKey(key, index, version === "untagged" ? null : version);
      const part = shelf.get(name);
      if (!part) throw new RelayError(404, "no such blob");
      return part;
    },
  };
  return api;
}

export function engineFor(
  device: ReturnType<typeof fakeDevice>,
  relay: SyncRelayApi,
  k: Uint8Array = testMasterKey,
  options: {
    batchSize?: number;
    blobBatchSize?: number;
    blobChunkBytes?: number;
    checkpointPublish?: { minEvents?: number; everyEvents?: number; retryMs?: number };
    onProgress?: (progress: SyncCycleProgress) => void;
  } = {},
) {
  return createSyncEngine({
    store: device.store,
    relay,
    masterKey: () => k,
    observe: (stamps) => device.observed.push(...stamps),
    batchSize: options.batchSize ?? 2, // small on purpose: exercise batching/pagination
    blobBatchSize: options.blobBatchSize,
    blobChunkBytes: options.blobChunkBytes,
    // Publishing is off by default in the harness (thresholds nobody reaches),
    // so the pre-existing suites see the cycle they always did.
    checkpointPublish: options.checkpointPublish ?? { minEvents: 1_000_000 },
    onProgress: options.onProgress,
  });
}
