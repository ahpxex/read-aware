/**
 * This device's place in the account's device list, kept up after sync
 * cycles succeed (the scheduler calls `afterRelayCycle`):
 *
 * - Its label. A device sends its name and platform when it signs in; a
 *   session that signed in before device names existed, or a computer
 *   renamed since, labels itself once with PUT /v1/devices/current. The last
 *   label the relay confirmed is remembered on this device, so an unchanged
 *   label costs no request.
 * - The "library is on N devices" moment. A fresh connect marks it owed
 *   (`oweDevicesMoment`); the first cycle that succeeds afterwards takes the
 *   mark, counts the account's devices and announces the count through
 *   `sync-devices-counted`, which the UI shows once. Routine cycles owe
 *   nothing, and a list that cannot be read is logged and skipped — the
 *   moment is a courtesy, never a retry loop.
 */
import type { AccountDevice, DeviceLabel } from "@read-aware/core";
import { emitAppEvent } from "../app-events";
import type { DomainActor } from "../domain-actor";
import { localKV } from "../local-store";
import { createLogger } from "../logger";
import { currentDeviceLabel, sameDeviceLabel } from "./device-identity";
import { RelayError, type RelayClient } from "./relay-client";

const log = createLogger("sync");

/** The label the relay last confirmed for this device (device-local KV). */
export const DEVICE_LABEL_KV_KEY = "read-aware-sync-device-label";
/** Set by a fresh connect until the first successful cycle shows the moment. */
export const DEVICES_MOMENT_KV_KEY = "read-aware-sync-devices-moment";

/** A relay without device lists answers these; there is nothing to retry. */
const UNSUPPORTED_STATUSES = new Set([404, 405, 501]);

export type DevicePresenceDeps = {
  relay: () => Pick<RelayClient, "labelCurrentDevice" | "listDevices">;
  label: () => Promise<DeviceLabel>;
  kv: Pick<typeof localKV, "getItem" | "setItemAsync" | "removeItemAsync">;
  announce: (count: number, origin: DomainActor) => void;
};

const defaultDeps: Omit<DevicePresenceDeps, "relay"> = {
  label: currentDeviceLabel,
  kv: localKV,
  announce: (count, origin) => emitAppEvent("sync-devices-counted", { count }, origin),
};

function storedLabel(kv: DevicePresenceDeps["kv"]): DeviceLabel | null {
  const raw = kv.getItem(DEVICE_LABEL_KV_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DeviceLabel>;
    return typeof parsed.platform === "string" && (typeof parsed.name === "string" || parsed.name === null)
      ? (parsed as DeviceLabel)
      : null;
  } catch {
    // Unreadable bookkeeping only costs one relabel.
    return null;
  }
}

/** A fresh connect: the first successful cycle after it shows the moment. */
export function oweDevicesMoment(accountId: string): Promise<void> {
  return localKV.setItemAsync(DEVICES_MOMENT_KV_KEY, accountId);
}

/** Disconnected (or switched to a plugin transport) before it was shown. */
export function forgetDevicesMoment(): Promise<void> {
  return localKV.removeItemAsync(DEVICES_MOMENT_KV_KEY);
}

/**
 * One per scheduler start: the label is checked on the first successful
 * cycle of each start (a launch, a reconnect), the moment whenever it is owed.
 */
export function createDevicePresence(
  relay: DevicePresenceDeps["relay"],
  overrides: Partial<Omit<DevicePresenceDeps, "relay">> = {},
) {
  const deps: DevicePresenceDeps = { ...defaultDeps, ...overrides, relay };
  let labelChecked = false;

  async function keepLabel(): Promise<void> {
    if (labelChecked) return;
    labelChecked = true;
    const label = await deps.label();
    const confirmed = storedLabel(deps.kv);
    if (confirmed && sameDeviceLabel(confirmed, label)) return;
    try {
      await deps.relay().labelCurrentDevice(label);
    } catch (error) {
      if (error instanceof RelayError && UNSUPPORTED_STATUSES.has(error.status)) {
        log.info("relay keeps no device list; this device stays unlabelled there");
        return;
      }
      // Asked again at the next start: a label is not worth a retry loop.
      log.warn("could not label this device in the account's device list", error);
      return;
    }
    await deps.kv.setItemAsync(DEVICE_LABEL_KV_KEY, JSON.stringify(label));
  }

  async function showMomentIfOwed(origin: DomainActor): Promise<void> {
    if (!deps.kv.getItem(DEVICES_MOMENT_KV_KEY)) return;
    // Taken before the list is read: once per connect, whatever happens next.
    await deps.kv.removeItemAsync(DEVICES_MOMENT_KV_KEY);
    let devices: AccountDevice[];
    try {
      devices = await deps.relay().listDevices();
    } catch (error) {
      log.warn("device list unreadable; skipping the devices moment", error);
      return;
    }
    // A first device has no one to share the library with yet.
    if (devices.length >= 2) deps.announce(devices.length, origin);
  }

  return {
    /** After a sync cycle against the relay succeeded. Never throws. */
    async afterRelayCycle(origin: DomainActor): Promise<void> {
      try {
        await keepLabel();
        await showMomentIfOwed(origin);
      } catch (error) {
        log.warn("device list upkeep failed", error);
      }
    },
  };
}
