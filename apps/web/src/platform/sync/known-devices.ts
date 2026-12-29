/**
 * The account's other devices as the relay last listed them, kept on this
 * device: offline, the sync page can still say what waits to reach the phone.
 * Bound to the account it was read for, so another account never sees it, and
 * forgotten when this device disconnects.
 */
import type { AccountDevice } from "@read-aware/core";
import { localKV } from "../local-store";

export const KNOWN_DEVICES_KV_KEY = "read-aware-sync-known-devices";

type KnownDevices = { accountId: string; devices: readonly AccountDevice[] };

export function knownDevices(accountId: string): readonly AccountDevice[] | null {
  const raw = localKV.getItem(KNOWN_DEVICES_KV_KEY);
  if (!raw) return null;
  try {
    const kept = JSON.parse(raw) as Partial<KnownDevices>;
    return kept.accountId === accountId && Array.isArray(kept.devices) ? kept.devices : null;
  } catch {
    // Unreadable, it says no more than nothing kept; the next list replaces it.
    return null;
  }
}

export function rememberDevices(accountId: string, devices: readonly AccountDevice[]): void {
  const kept = JSON.stringify({ accountId, devices } satisfies KnownDevices);
  if (localKV.getItem(KNOWN_DEVICES_KV_KEY) !== kept) localKV.setItemAfterBackup(KNOWN_DEVICES_KV_KEY, kept);
}

export function forgetKnownDevices(): Promise<void> {
  return localKV.removeItemAsync(KNOWN_DEVICES_KV_KEY);
}
