import { localKV } from "./local-store";

/** Host-owned execution identity, never a portable plugin preference. Both
 * current receipts and legacy attempt stamps belong to this device. */
export function isPluginScheduleStateKey(key: string): boolean {
  return /^read-aware-plugin\.[^.]+\.schedule-(?:state|runs)$/.test(key);
}

/**
 * The declared settings each installed plugin keeps on this device
 * (`deviceLocal` in its manifest's `settings`, `schemas.settings` 1.1): a connection's
 * server, folder or account, say, which another device must not take over.
 * The roaming overlay needs them before any plugin manifest is read (it runs
 * at boot, ahead of the plugin host), so the host records them here, in this
 * device's own store, whenever its list of installed plugins changes; the
 * record itself never roams.
 */
const DEVICE_LOCAL_SETTINGS_KEY = "read-aware-plugins-device-local-settings";

type DeviceLocalSettings = Record<string, readonly string[]>;

function readDeviceLocalSettings(): DeviceLocalSettings {
  try {
    const raw = localKV.getItem(DEVICE_LOCAL_SETTINGS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        (entry): entry is [string, string[]] =>
          Array.isArray(entry[1]) && entry[1].every((field) => typeof field === "string"),
      ),
    );
  } catch {
    // An unreadable record declares nothing: the settings roam as before it existed.
    return {};
  }
}

/** The plugin settings key's device-local fields, or none for any other key. */
export function pluginSettingsDeviceLocalFields(key: string): readonly string[] {
  const pluginId = /^read-aware-plugin\.([^.]+)\.settings$/.exec(key)?.[1];
  return pluginId ? (readDeviceLocalSettings()[pluginId] ?? []) : [];
}

/**
 * Records the device-local settings of the installed plugins: `declared` maps
 * each plugin whose manifest was read to its device-local field ids; a plugin
 * in `unread` (installed, but its manifest could not be read just now) keeps
 * what was recorded for it. Plugins in neither are no longer installed.
 */
export function declarePluginDeviceLocalSettings(
  declared: Readonly<Record<string, readonly string[]>>,
  unread: readonly string[] = [],
): void {
  const recorded = readDeviceLocalSettings();
  const next: DeviceLocalSettings = {};
  for (const id of unread) if (recorded[id]?.length) next[id] = recorded[id];
  for (const [id, fields] of Object.entries(declared)) if (fields.length) next[id] = [...fields].sort();
  const canonical = (value: DeviceLocalSettings) =>
    JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
  if (canonical(next) === canonical(recorded)) return;
  localKV.setItemAfterBackup(DEVICE_LOCAL_SETTINGS_KEY, canonical(next));
}
