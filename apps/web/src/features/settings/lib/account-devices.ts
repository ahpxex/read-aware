/**
 * Pure helpers for the account's device list (AccountDevicesGroup).
 */
import type { AccountDevice, DevicePlatform } from "@read-aware/core";

/** This device first, then the others as the relay ordered them (most recently active first). */
export function orderAccountDevices(devices: readonly AccountDevice[]): AccountDevice[] {
  return [...devices.filter((device) => device.current), ...devices.filter((device) => !device.current)];
}

/** Which kind of device to draw: a phone, a tablet, a computer or a browser. */
export type DeviceKind = "phone" | "tablet" | "computer" | "browser" | "unknown";

const COMPUTERS: readonly DevicePlatform[] = ["macos", "windows", "linux"];

export function deviceKind(device: Pick<AccountDevice, "name" | "platform">): DeviceKind {
  if (device.platform === null) return "unknown";
  if (device.platform === "web") return "browser";
  if (COMPUTERS.includes(device.platform)) return "computer";
  // iOS names itself by model family (apps/desktop device_identity.rs).
  if (device.platform === "ios" && device.name === "iPad") return "tablet";
  return "phone";
}
