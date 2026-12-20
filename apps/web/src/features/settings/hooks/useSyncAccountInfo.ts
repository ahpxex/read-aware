/**
 * React face of the relay account snapshot (platform/sync/account-info): the
 * email, plan and usage the Account page, Data & Sync and AI settings show.
 * While `active`, the snapshot is refreshed on mount and whenever a quota
 * block starts or clears; every reader shares the one snapshot.
 */
import { useEffect, useSyncExternalStore } from "react";
import {
  getSyncAccountInfoSnapshot,
  refreshSyncAccountInfo,
  subscribeSyncAccountInfo,
  type SyncAccountInfo,
} from "../../../platform/sync/account-info";

export type { SyncAccountInfo };

/** `active` = connected through the relay and a surface wants the numbers. */
export function useSyncAccountInfo(active: boolean, quotaBlocked = false): SyncAccountInfo | null {
  const info = useSyncExternalStore(subscribeSyncAccountInfo, getSyncAccountInfoSnapshot, getSyncAccountInfoSnapshot);

  useEffect(() => {
    // Failures are logged by the store and leave the last answer in place.
    if (active) void refreshSyncAccountInfo();
  }, [active, quotaBlocked]);

  return active ? info : null;
}
