/**
 * The relay's view of the connected account — email, plan, and usage against
 * that plan's limits — as one snapshot every surface reads: the Account page,
 * Data & Sync's upload backlog, and the AI settings' built-in models. The
 * local store keeps only the opaque account id (identity lives on the relay),
 * so the snapshot is fetched while one of those surfaces is showing, again
 * when a quota block starts or clears, and when a paid checkout returns to
 * the app — a buyer coming back can still have the same page open.
 *
 * The snapshot belongs to one connection: a sign-out, a new sign-in or a
 * switch to a plugin transport (each bumps the scheduler's connection
 * generation) leaves the previous account's numbers unread.
 */
import type { SyncPlanSource, SyncTier, SyncTierLimits } from "@read-aware/core";
import { createLogger } from "../logger";
import {
  getSyncConnectionGeneration,
  getSyncStatusSnapshot,
  noteRelayFailure,
  syncRelayClient,
} from "./sync-scheduler";

export type SyncAccountInfo = {
  email: string;
  /** Book files, covers and fonts: the plan's storage. */
  blobBytesUsed: number;
  /** Synced reading data stored as blobs, against `limits.maxAccountRecordBytes`. */
  recordBytesUsed: number;
  eventsUsed: number;
  /** Built-in AI credits consumed this UTC month. */
  aiCreditsUsed: number;
  tier: SyncTier;
  /** The website's billing portal can manage the plan. */
  hasBilling: boolean;
  /** Where the plan was bought; null for the free plan, and from a relay that does not say. */
  planSource: SyncPlanSource | null;
  limits: SyncTierLimits;
};

const log = createLogger("sync");

let snapshot: { generation: number; info: SyncAccountInfo } | null = null;
/** Why the latest read failed, until one succeeds: a failed read is not "no account yet". */
let failure: { generation: number; error: unknown } | null = null;
let inFlight: { generation: number; request: Promise<void> } | null = null;
const listeners = new Set<() => void>();

function publish(next: typeof snapshot) {
  snapshot = next;
  failure = null;
  for (const listener of listeners) listener();
}

function publishFailure(next: NonNullable<typeof failure>) {
  failure = next;
  for (const listener of listeners) listener();
}

export function subscribeSyncAccountInfo(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The current connection's account, or null before the relay first answers. */
export function getSyncAccountInfoSnapshot(): SyncAccountInfo | null {
  return snapshot && snapshot.generation === getSyncConnectionGeneration() ? snapshot.info : null;
}

/**
 * Why the current connection's latest read of the account failed, or null
 * when it succeeded or has not failed. Surfaces that have no answer yet tell
 * a failure (the server down, a refused session) apart from one still on its
 * way; a later success clears it.
 */
export function getSyncAccountInfoFailure(): unknown {
  return failure && failure.generation === getSyncConnectionGeneration() ? failure.error : null;
}

/**
 * Ask the relay for the account again. Concurrent callers on one connection
 * share a request. A failure keeps the last answer (offline, an expired
 * session), is logged, and is kept as the failure until a read succeeds.
 */
export function refreshSyncAccountInfo(): Promise<void> {
  const status = getSyncStatusSnapshot();
  if (!status.accountConnected || status.backend !== "relay") return Promise.resolve();
  const generation = getSyncConnectionGeneration();
  if (inFlight?.generation === generation) return inFlight.request;
  const request = syncRelayClient()
    .account()
    .then((account) => {
      if (generation !== getSyncConnectionGeneration()) return;
      publish({
        generation,
        info: {
          email: account.email,
          blobBytesUsed: account.blobBytesUsed,
          // A relay that predates the reading-data ledger sends neither its
          // usage nor its ceiling: its blobBytesUsed holds that data, under
          // no separate ceiling.
          recordBytesUsed: account.recordBytesUsed ?? 0,
          eventsUsed: account.eventsUsed,
          aiCreditsUsed: account.aiCreditsUsed,
          tier: account.tier,
          hasBilling: account.hasBilling ?? false,
          planSource: account.planSource ?? null,
          limits: { ...account.limits, maxAccountRecordBytes: account.limits.maxAccountRecordBytes ?? null },
        },
      });
    })
    .catch((error: unknown) => {
      log.warn("sync account info fetch failed", error);
      if (generation === getSyncConnectionGeneration()) publishFailure({ generation, error });
      noteRelayFailure(error, generation);
    })
    .finally(() => {
      if (inFlight?.request === request) inFlight = null;
    });
  inFlight = { generation, request };
  return request;
}
