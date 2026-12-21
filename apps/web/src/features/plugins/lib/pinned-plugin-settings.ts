import { atom } from "jotai";
import { causalActor, stampEventCause, type DomainActor } from "@/platform/domain-actor";
import { afterLocalKVWrites, localKV, onLocalKVChange } from "@/platform/local-store";

/**
 * The plugins whose settings page the reader pinned to the Settings rail, in
 * the order they were pinned. Every plugin's page sits under Settings →
 * Plugins; a pinned one is also listed at the foot of the rail, as plugin pages
 * were before they moved under Plugins. A layout preference like the reader's
 * pins: device-local (not in the roaming allowlist), and kept while the plugin
 * stays installed.
 */
const STORAGE_KEY = "read-aware-plugins-pinned-settings";

export function readPinnedPluginSettings(origin?: DomainActor, raw?: string | null): readonly string[] {
  return stampEventCause(parsePinned(raw), origin);
}

function parsePinned(raw?: string | null): string[] {
  try {
    if (raw === undefined) raw = localKV.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((id): id is string => typeof id === "string" && id.length > 0))];
  } catch {
    // A malformed value pins nothing, the default.
    return [];
  }
}

/** Pin a plugin's settings page to the rail (after those already pinned), or unpin it. */
export function setPluginSettingsPinned(id: string, pinned: boolean, origin: DomainActor = "user"): Promise<void> {
  origin = causalActor(origin);
  return afterLocalKVWrites(() => {
    const current = parsePinned();
    const next = pinned ? [...current.filter((entry) => entry !== id), id] : current.filter((entry) => entry !== id);
    return localKV.setItemAsync(STORAGE_KEY, JSON.stringify(next), origin);
  });
}

/** Drop an uninstalled plugin's pin, so installing it again starts unpinned. */
export function forgetPluginSettingsPin(id: string, origin: DomainActor = "user"): Promise<void> {
  if (!parsePinned().includes(id)) return Promise.resolve();
  return setPluginSettingsPinned(id, false, origin);
}

/** The stored pins, seeded synchronously so Settings opens with its final rail. */
export const pinnedPluginSettingsAtom = atom<readonly string[]>(readPinnedPluginSettings());
pinnedPluginSettingsAtom.onMount = (set) => {
  set(readPinnedPluginSettings());
  return onLocalKVChange((key, value, origin) => {
    if (key === STORAGE_KEY) set(readPinnedPluginSettings(origin, value));
  });
};
