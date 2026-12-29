/**
 * What the reader finds on another of the account's devices, from what this
 * one knows: when the relay last heard from it, and what this device has not
 * been able to send. Pure; the words are `sync-overview-text.ts`'s.
 */
import type { AccountDevice } from "@read-aware/core";
import type { SyncMoment } from "./sync-overview";

const DAY_MS = 24 * 60 * 60 * 1000;

export type DeviceStanding =
  /** Not opened for days: it catches up when it is. */
  | { kind: "away"; days: number }
  /** What was read here since `since` has not left this device. */
  | { kind: "behind"; since: number | null }
  /** Everything but these books' files can be had there. */
  | { kind: "missing"; books: number }
  | { kind: "ready" };

/** Moments in which nothing this device writes gets out. */
const CUT_OFF: ReadonlySet<SyncMoment["kind"]> = new Set(["paused", "stopped", "failing", "connecting"]);

export function deviceStanding(
  device: Pick<AccountDevice, "lastSeenAt">,
  {
    moment,
    unsentChanges,
    booksMissing,
    lastSyncAt,
    now,
  }: {
    moment: SyncMoment;
    /** Changes other than files waiting on this device. */
    unsentChanges: number;
    /** Books whose files the relay does not hold. */
    booksMissing: number;
    lastSyncAt: number | null;
    now: number;
  },
): DeviceStanding {
  const days = Math.floor((now - Date.parse(device.lastSeenAt)) / DAY_MS);
  if (days >= 1) return { kind: "away", days };
  if ((unsentChanges > 0 || lastSyncAt === null) && CUT_OFF.has(moment.kind))
    return { kind: "behind", since: lastSyncAt };
  if (booksMissing > 0) return { kind: "missing", books: booksMissing };
  return { kind: "ready" };
}
