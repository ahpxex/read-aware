/**
 * React face of the relay account snapshot (platform/sync/account-info): the
 * email, plan and usage the Account page, Data & Sync and AI settings show.
 * While `active`, the snapshot is refreshed on mount and whenever a quota
 * block starts, clears or changes ledger; every reader shares the one
 * snapshot. While the relay has not answered (offline, the relay down), it is
 * asked again when the network comes back and when a sync cycle reaches the
 * relay, so the plan shows once the device is back online, as the page says.
 */
import { useEffect, useSyncExternalStore } from "react";
import {
  getSyncAccountInfoFailure,
  getSyncAccountInfoSnapshot,
  refreshSyncAccountInfo,
  subscribeSyncAccountInfo,
  type SyncAccountInfo,
} from "@/platform/sync/account-info";
import { getSyncStatusSnapshot, subscribeSyncStatus } from "@/platform/sync/sync-scheduler";
import type { QuotaBlock } from "../lib/plan-value";

export type { SyncAccountInfo };

const lastSyncAtOf = () => getSyncStatusSnapshot().lastSyncAt;

/** `active` = connected through the relay and a surface wants the numbers. */
export function useSyncAccountInfo(active: boolean, quotaBlock: QuotaBlock = null): SyncAccountInfo | null {
  const info = useSyncExternalStore(subscribeSyncAccountInfo, getSyncAccountInfoSnapshot, getSyncAccountInfoSnapshot);
  const lastSyncAt = useSyncExternalStore(subscribeSyncStatus, lastSyncAtOf, lastSyncAtOf);
  const answered = info !== null;

  useEffect(() => {
    // Failures are logged by the store and leave the last answer in place.
    if (active) void refreshSyncAccountInfo();
  }, [active, quotaBlock]);

  // Unanswered: a completed cycle proves the relay answers again.
  useEffect(() => {
    if (active && !answered) void refreshSyncAccountInfo();
  }, [active, answered, lastSyncAt]);

  // Unanswered: the network coming back is the other sign the relay can answer.
  useEffect(() => {
    if (!active || answered) return;
    const retry = () => void refreshSyncAccountInfo();
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [active, answered]);

  return active ? info : null;
}

/**
 * Why the relay could not give the account, while no answer is in hand (a
 * read that failed after one that worked keeps that answer instead). Null
 * while the account loads, once it is read, and while `active` is false.
 */
export function useSyncAccountInfoFailure(active: boolean): unknown {
  const info = useSyncExternalStore(subscribeSyncAccountInfo, getSyncAccountInfoSnapshot, getSyncAccountInfoSnapshot);
  const failure = useSyncExternalStore(subscribeSyncAccountInfo, getSyncAccountInfoFailure, getSyncAccountInfoFailure);
  return active && info === null ? failure : null;
}

/** Ask the relay for the account again (a reader's retry). */
export const retrySyncAccountInfo = (): Promise<void> => refreshSyncAccountInfo();
