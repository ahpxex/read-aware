/**
 * The engine's local side bound to Tauri IPC — outbox reads and
 * acknowledgements, the merge entry point, cursors, and blob bytes. Every
 * command here lands in `storage/sync.rs` / `storage/events.rs`, which the
 * Rust suite covers. Successful projection changes emit reload hints here,
 * before later network work can fail and hide an already-committed merge.
 *
 * Every entry point that merges into the log also moves the HLC past the
 * store's frontier afterwards. The clock observes each pulled stamp first,
 * but it declines one far past every clock it trusts (platform/hlc), while
 * the store may still apply that event when this device has no better
 * evidence (a clock reading 1970); local writes must then still sort after it.
 */
import { invoke } from "../ipc";
import { isTauri } from "../environment";
import { createLogger } from "../logger";
import { emitAppEvent } from "../app-events";
import { localDeviceId, reseedClockFromFrontier } from "../domain-events";
import type { HlcStamp } from "@read-aware/core";
import { getDesktopBlobInfo, openDesktopBlobDownload, putDesktopBlob, readDesktopBlobRange } from "../blob-store";
import type { PlainEvent } from "../sync-envelope";
import type {
  BackfillReport,
  BackfillStatus,
  CheckpointInfo,
  MergeReport,
  SyncLocalStore,
  SyncOutboxCounts,
} from "./sync-engine";

export const EVENTS_FEED = "events";
/** The relay's deletion feed (blob-reclaim.ts) — its cursor shares the table,
 *  so an account adoption rewinds it with the events cursor. */
export const BLOB_DELETIONS_FEED = "blob-deletions";

async function feedCursor(feed: string): Promise<number> {
  const cursor = await invoke<{ remoteCursor: string | null } | null>("sync_cursor_get", { feed });
  const parsed = Number(cursor?.remoteCursor ?? "0");
  return Number.isFinite(parsed) ? parsed : 0;
}

export function createIpcSyncStore(): SyncLocalStore {
  return {
    outboxEvents: (limit, after) => invoke<PlainEvent[]>("sync_outbox_events", { limit, after: after ?? null }),
    markEventsPushed: (assigned) => invoke("sync_mark_events_pushed", { assigned }),
    markEventsFailed: (eventIds, error) => invoke("sync_mark_events_failed", { eventIds, error }),
    applyRemote: async (events, seqs) => {
      // `dormant`: events logged without taking effect yet (crates/store
      // storage/dormant.rs) — a newer app version's data, or a stamp far ahead.
      const result = await invoke<MergeReport & { dormant?: number }>("apply_remote_events", {
        events,
        seqs: seqs ?? null,
      });
      if (result.dormant) {
        log.warn("Pulled events wait in the log until this app can apply them or their time comes", {
          dormant: result.dormant,
        });
      }
      await reseedClockFromFrontier();
      if (result.applied > 0 || result.replayed) emitAppEvent("projections-invalidated", { source: "remote" });
      return result;
    },
    stageRemote: (events, seqs) => invoke<number>("stage_remote_events", { events, seqs: seqs ?? null }),
    finalizeStaged: async () => {
      await invoke("finalize_staged_events");
      await reseedClockFromFrontier();
      emitAppEvent("projections-invalidated", { source: "remote" });
    },
    outboxCounts: () => invoke<SyncOutboxCounts>("sync_outbox_counts"),
    unverifiedEvents: (limit) => invoke<string[]>("sync_unverified_events", { limit }),
    resolveEvents: (known, missing) => invoke("sync_resolve_events", { known, missing }),
    assumeEventsMissing: () => invoke<number>("sync_assume_events_missing"),
    unverifiedBlobs: (limit) =>
      invoke<Array<{ key: string; byteSize: number | null }>>("sync_unverified_blobs", { limit }),
    resolveBlobs: (present, absent) => invoke("sync_resolve_blobs", { present, absent }),
    assumeBlobsMissing: () => invoke<number>("sync_assume_blobs_missing"),
    schemaVersion: () => invoke<number>("checkpoint_schema_version"),
    maintainCheckpoint: () => invoke<CheckpointInfo | null>("checkpoint_maintain"),
    preparePublishCheckpoint: () => invoke<CheckpointInfo>("checkpoint_prepare_publish"),
    markCheckpointPublished: (id) => invoke("checkpoint_mark_published", { id }),
    restoreBootstrapCheckpoint: async (blobKey) => {
      const result = await invoke<CheckpointInfo>("checkpoint_restore_bootstrap", { blobKey });
      await reseedClockFromFrontier();
      emitAppEvent("projections-invalidated", { source: "remote" });
      return result;
    },
    backfillStatus: () => invoke<BackfillStatus | null>("sync_backfill_status"),
    backfillEvents: async (events, seqs) => {
      const result = await invoke<BackfillReport>("sync_backfill_events", { events, seqs });
      await reseedClockFromFrontier();
      if (result.replayed) emitAppEvent("projections-invalidated", { source: "remote" });
      return result;
    },
    settleBackfill: async () => {
      const result = await invoke<BackfillStatus | null>("sync_backfill_settle");
      await reseedClockFromFrontier();
      if (result?.complete) emitAppEvent("projections-invalidated", { source: "remote" });
      return result;
    },
    deviceId: () => localDeviceId(),
    eventsCursor: () => feedCursor(EVENTS_FEED),
    setEventsCursor: (cursor: number, hlc: HlcStamp | null) =>
      invoke("sync_cursor_set", {
        cursor: { feedName: EVENTS_FEED, remoteCursor: String(cursor), hlc },
      }),
    outboxBlobs: (limit) => invoke<Array<{ key: string }>>("sync_outbox_blobs", { limit }),
    markBlobsPushed: (keys) => invoke("sync_mark_blobs_pushed", { keys }),
    markBlobsFailed: (keys, error) => invoke("sync_mark_blobs_failed", { keys, error }),
    markBlobsRejected: (keys, error) => invoke("sync_mark_blobs_rejected", { keys, error }),
    quotaRejectedBlobs: () => invoke<Array<{ key: string; byteSize: number | null }>>("sync_quota_rejected_blobs"),
    requeueBlobs: (keys) => invoke("sync_requeue_blobs", { keys }),
    async blobInfo(key) {
      const info = await getDesktopBlobInfo(key);
      return info ? { byteSize: info.byteSize, sha256: info.sha256 } : null;
    },
    readBlobRange: (key, offset, length) => readDesktopBlobRange(key, offset, length),
    releasedBlobs: (limit) => invoke<string[]>("sync_released_blobs", { limit }),
    markBlobsReleased: (keys) => invoke("sync_mark_blobs_released", { keys }),
    blobsDeletedRemotely: (keys) => invoke<number>("sync_blobs_deleted_remotely", { keys }),
    reverifyRelayBlobs: () => invoke<number>("sync_reverify_relay_blobs"),
    blobDeletionsCursor: () => feedCursor(BLOB_DELETIONS_FEED),
    setBlobDeletionsCursor: (cursor) =>
      invoke("sync_cursor_set", {
        cursor: { feedName: BLOB_DELETIONS_FEED, remoteCursor: String(cursor), hlc: null },
      }),
    async writeBlob(key, bytes) {
      await putDesktopBlob(key, bytes);
    },
    async openBlobDownload(key, partCount, version) {
      const download = await openDesktopBlobDownload(key, partCount, version);
      return {
        nextPart: download.nextPart,
        appendPart: (index, bytes) => download.appendPart(index, bytes),
        commit: async () => {
          await download.commit();
        },
      };
    },
    touch: (kind) => invoke("sync_profile_touch", { field: kind }),
  };
}

export type SyncProfile = {
  syncEnabled: boolean;
  remoteAccountId: string | null;
  encryptionKeyRef: string | null;
  lastPushAt: string | null;
  lastPullAt: string | null;
};

/**
 * The persisted profile as every view of it sees it: one snapshot, published
 * whenever a read finds it changed or a write lands, so the panels that show
 * the connection (the relay and transport groups in Data & Sync, the AI
 * panel's ReadAware account) never hold copies of their own. Null until the
 * first read, and in a browser build, which has no profile.
 */
let profileSnapshot: SyncProfile | null = null;
const profileListeners = new Set<() => void>();
const log = createLogger("sync");

function publishSyncProfile(profile: SyncProfile) {
  const previous = profileSnapshot;
  if (previous && (Object.keys(profile) as (keyof SyncProfile)[]).every((key) => previous[key] === profile[key]))
    return;
  profileSnapshot = profile;
  for (const listener of profileListeners) listener();
}

export const getSyncProfile = async (): Promise<SyncProfile> => {
  const profile = await invoke<SyncProfile>("sync_profile_get");
  publishSyncProfile(profile);
  return profile;
};
export const setSyncProfile = async (profile: SyncProfile): Promise<void> => {
  await invoke("sync_profile_set", { profile });
  publishSyncProfile(profile);
};

export const getSyncProfileSnapshot = (): SyncProfile | null => profileSnapshot;

/** Watch the profile snapshot; the first watcher has it read. */
export function subscribeSyncProfile(listener: () => void): () => void {
  profileListeners.add(listener);
  if (profileListeners.size === 1 && isTauri())
    getSyncProfile().catch((error: unknown) => log.error("could not read the sync profile", error));
  return () => {
    profileListeners.delete(listener);
  };
}

/**
 * Bind the local push/pull bookkeeping to this account — a connect to a
 * DIFFERENT account resets it wholesale (every event and blob re-enters the
 * outbox, the pull cursor rewinds), because "already pushed" was only ever
 * true of the previous account's mailbox. Resolves to whether a reset ran.
 */
export const adoptSyncAccount = (accountId: string) => invoke<boolean>("sync_adopt_account", { accountId });
