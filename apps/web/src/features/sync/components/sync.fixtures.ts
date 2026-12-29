/**
 * Sync status snapshots for the story files.
 *
 * The real snapshots come from a module-level singleton the scheduler owns, so
 * they are written out here instead — one per state the surfaces have to
 * render. Story-only; nothing in the product imports this.
 */
import { STAFF_LIMITS, syncPlan, type SyncTier } from "@read-aware/core";
import type { SyncAccountInfo } from "@/platform/sync/account-info";
import type { SyncCycleProgress } from "@/platform/sync/sync-engine";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";
import type { SyncProfile } from "@/platform/sync/sync-store";
import type { RegisteredSyncTransport } from "@/platform/sync/transport-registry";
import type { SyncBookBacklogRow } from "../hooks/useSyncStatus";

/** A fixed instant, so "last synced at" never drifts between renders. */
export const LAST_SYNC = new Date(2026, 5, 28, 20, 14).getTime();

const base: SyncStatusSnapshot = {
  state: "idle",
  accountConnected: true,
  backend: "relay",
  transportRef: null,
  lastSyncAt: LAST_SYNC,
  lastErrorCode: null,
  progress: null,
  waiting: null,
  retryAt: null,
  cycleTotals: null,
  lastCycle: { pulled: 12, pushed: 4, blobs: 1 },
  backfillRemaining: 0,
};

const emptyProgress: SyncCycleProgress = {
  phase: "pull",
  verified: 0,
  backfilled: 0,
  backfillFrontier: 0,
  backfillCursor: 0,
  pulled: 0,
  received: 0,
  pushed: 0,
  blobsDone: 0,
  blobsTotal: 0,
  blobsUploaded: 0,
  blobsFailed: 0,
  blobKey: null,
  blobDirection: null,
  blobPartsDone: 0,
  blobPartsTotal: 0,
};

export function snapshot(patch: Partial<SyncStatusSnapshot> = {}): SyncStatusSnapshot {
  return { ...base, ...patch };
}

/** Settled, with a successful cycle behind it. */
export const idle = snapshot();

/** Connected but never synced — no "last synced" time to show yet. */
export const neverSynced = snapshot({ lastSyncAt: null, lastCycle: null });

/**
 * Pulling. The relay never says how much remains, so this phase is honestly
 * indeterminate: no fraction, no bar.
 */
export const pulling = snapshot({
  state: "syncing",
  progress: { ...emptyProgress, phase: "pull", pulled: 37 },
});

/** Pushing, where the outbox size makes an honest denominator. */
export const pushing = snapshot({
  state: "syncing",
  cycleTotals: { events: 120, blobs: 2 },
  progress: { ...emptyProgress, phase: "push", pulled: 40, pushed: 76 },
});

/** Uploading a book file, chunked — the bar moves per part, not per file. */
export const uploadingBook = snapshot({
  state: "syncing",
  cycleTotals: { events: 120, blobs: 3 },
  progress: {
    ...emptyProgress,
    phase: "blobs",
    pulled: 40,
    pushed: 120,
    blobsDone: 1,
    blobsTotal: 3,
    blobKey: "bookfile:book-pale-fire",
    blobDirection: "up",
    blobPartsDone: 3,
    blobPartsTotal: 8,
  },
});

/** Downloading a book from another device. */
export const downloadingBook = snapshot({
  state: "syncing",
  cycleTotals: { events: 0, blobs: 2 },
  progress: {
    ...emptyProgress,
    phase: "blobs",
    blobsDone: 0,
    blobsTotal: 2,
    blobKey: "bookfile:book-sea",
    blobDirection: "down",
    blobPartsDone: 5,
    blobPartsTotal: 6,
  },
});

/** A lazy blob fetch outside a cycle: part counters, no cycle denominator. */
export const singleBlobNoTotals = snapshot({
  state: "syncing",
  progress: {
    ...emptyProgress,
    phase: "blobs",
    blobKey: "bookfile:book-annals",
    blobDirection: "down",
    blobPartsDone: 2,
    blobPartsTotal: 9,
  },
});

/** Between two batches of a long queue: the bar keeps to the files. */
export const sendingBetweenFiles = snapshot({
  state: "syncing",
  backend: "transport",
  transportRef: "plugin:webdav-sync:webdav",
  cycleTotals: { events: 24, blobs: 172 },
  progress: { ...emptyProgress, phase: "push", pushed: 12, blobsDone: 40, blobsTotal: 212 },
});

/** The WebDAV server took no more for now; the run goes on by itself. */
export const waitingForServer = snapshot({
  state: "syncing",
  backend: "transport",
  transportRef: "plugin:webdav-sync:webdav",
  waiting: { until: LAST_SYNC + 4 * 60_000, code: "sync/rate-limited" },
  lastCycle: { pulled: 0, pushed: 130, blobs: 130 },
});

/** The cycle failed; the relay's own message is what surfaces. */
export const failed = snapshot({
  state: "error",
  lastErrorCode: "sync/quota",
});

/** A failure with no message to show — the generic wording stands in. */
export const failedWithoutMessage = snapshot({ state: "error", lastErrorCode: null });

/** The relay rejected the session (401). Terminal: no retry heals it. */
export const unauthenticated = snapshot({ state: "unauthenticated" });

/** No account connected at all. */
export const disabled = snapshot({
  state: "disabled",
  accountConnected: false,
  backend: null,
  transportRef: null,
  lastSyncAt: null,
  lastCycle: null,
  backfillRemaining: 0,
});

/** Work still owed to the relay, as the popover polls it. */
export const backlog = { events: 214, blobs: 3 };

const MiB = 1024 * 1024;

/**
 * The relay's account as the Account page and Data & Sync read it, on a
 * plan from the shared catalog (staff takes the catalog's staff limits).
 */
export function accountInfo(tier: SyncTier, patch: Partial<SyncAccountInfo> = {}): SyncAccountInfo {
  return {
    email: "reader@example.com",
    blobBytesUsed: 31 * MiB,
    recordBytesUsed: 3 * MiB,
    eventsUsed: 18_402,
    aiCreditsUsed: tier === "pro" || tier === "max" ? 1_240 : 0,
    tier,
    hasBilling: tier !== "free" && tier !== "staff",
    planSource: tier === "free" || tier === "staff" ? null : "stripe",
    limits: tier === "staff" ? STAFF_LIMITS : syncPlan(tier).limits,
    ...patch,
  };
}

/** A book in the per-book upload backlog, waiting to upload by default. */
export function bookRow(bookId: string, title: string, patch: Partial<SyncBookBacklogRow> = {}): SyncBookBacklogRow {
  return {
    bookId,
    title,
    byteSize: 18 * MiB,
    pushState: "pending",
    lastError: null,
    localBytes: true,
    ...patch,
  };
}

/** The persisted profile of a device connected to the relay. */
export const relayProfile: SyncProfile = {
  syncEnabled: true,
  remoteAccountId: "acct_9f4c2b7ae1d0",
  encryptionKeyRef: "key_local",
  lastPushAt: "2026-06-28T20:14:00.000Z",
  lastPullAt: "2026-06-28T20:14:00.000Z",
};

/** A registered plugin backend (the WebDAV plugin's). */
export const webdavTransport: RegisteredSyncTransport = {
  ref: "plugin:webdav-sync:webdav",
  pluginId: "webdav-sync",
  transportId: "webdav",
  generation: 0,
  label: "WebDAV",
  open: () => Promise.reject(new Error("storybook stand-in")),
};

/** Connected through the WebDAV plugin (its transport registered unless patched). */
export const viaWebdav = {
  profile: { ...relayProfile, remoteAccountId: "transport:webdav-sync:webdav:dav.example.com/readaware" },
  connectedTransport: { ref: webdavTransport.ref, endpointId: "dav.example.com/readaware" },
};
