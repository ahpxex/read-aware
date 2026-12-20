/**
 * How this device names itself in the account's device list: the native
 * shell's `device_identity` (apps/desktop/src-tauri/src/device_identity.rs —
 * the computer name on desktops, the model on phones), normalized the way
 * the relay stores it. A shell that cannot say names no device; the list then
 * shows the platform, in each reader's language.
 */
import { isDevicePlatform, normalizeDeviceName, type DeviceLabel, type DevicePlatform } from "@read-aware/core";
import { hostShell, isTauri } from "../environment";
import { invoke } from "../ipc";
import { createLogger } from "../logger";

const log = createLogger("sync");

/** The platform the webview sees, for when the native answer is missing. */
function shellPlatform(): DevicePlatform {
  const { platform } = hostShell();
  return isDevicePlatform(platform) ? platform : "web";
}

let identity: Promise<DeviceLabel> | null = null;

async function readDeviceLabel(): Promise<DeviceLabel> {
  if (!isTauri()) return { name: null, platform: "web" };
  try {
    const native = await invoke<{ name: string | null; platform: string }>("device_identity");
    return {
      name: native.name === null ? null : normalizeDeviceName(native.name),
      platform: isDevicePlatform(native.platform) ? native.platform : shellPlatform(),
    };
  } catch (error) {
    // Still a usable label: the list names this device by its platform.
    log.warn("device name unavailable; naming this device by its platform", error);
    identity = null; // asked again next time, not remembered as unnamed
    return { name: null, platform: shellPlatform() };
  }
}

/** This device's label, read once per launch. */
export function currentDeviceLabel(): Promise<DeviceLabel> {
  identity ??= readDeviceLabel();
  return identity;
}

export const sameDeviceLabel = (a: DeviceLabel, b: DeviceLabel): boolean =>
  a.name === b.name && a.platform === b.platform;
