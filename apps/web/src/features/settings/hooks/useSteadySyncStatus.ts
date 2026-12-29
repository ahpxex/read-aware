/**
 * The sync status as the page tells it. Most syncs are over in a moment (a
 * change from another device, the check every few minutes): the page keeps
 * saying what it said before one, until it has run long enough to notice, by
 * the same rule as the header's chip.
 */
import { useState } from "react";
import { syncMoving, useSyncIndicatorVisible } from "@/features/sync";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";

export function useSteadySyncStatus(status: SyncStatusSnapshot): SyncStatusSnapshot {
  const moving = syncMoving(status);
  const noticeable = useSyncIndicatorVisible(moving);
  const [settled, setSettled] = useState<SyncStatusSnapshot | null>(moving ? null : status);
  if (!moving && settled !== status) setSettled(status);
  // Another connection's last word says nothing about this one.
  const held = settled && settled.backend === status.backend && settled.transportRef === status.transportRef;
  return moving && !noticeable && held ? settled : status;
}
