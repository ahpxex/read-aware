/** The plugins on this device: which there are, which run, where they came from, and how listing and installing goes. */
import { atom, getDefaultStore } from "jotai";
import { causalActor, stampEventCause, type DomainActor } from "@/platform/domain-actor";
import { localKV } from "@/platform/local-store";
import { declarePluginDeviceLocalSettings } from "@/platform/plugin-local-state";
import type { InstalledPlugin, PluginInstallSource } from "../lib/plugin-types";

const store = getDefaultStore();

/** Installed plugins (manifest + enabled + activation error), for settings. */
export const installedPluginsAtom = atom<InstalledPlugin[]>(stampEventCause([]));

/**
 * True once `initializePlugins` has enumerated and activated everything (or
 * decided there is nothing to run, e.g. in a plain browser). Appearance
 * resolution uses this to tell "plugin not started YET" (keep the persisted
 * boot skin) from "plugin genuinely gone" (fall back to system).
 */
export const pluginsReadyAtom = atom(false);

export function markPluginsReady(): void {
  store.set(pluginsReadyAtom, true);
}

/**
 * Why this session could not list the installed plugins, or null. The list
 * is then unknown, not empty: Settings → Plugins shows the failure (with a
 * retry when one can work) instead of "no plugins installed".
 */
export const pluginsListFailureAtom = atom<Error | null>(null);

/**
 * The plugins being installed or updated right now, from the first step of
 * the install to its last (the plugin host's `withPluginInstall`). Every view
 * that offers an install reads it, so no view offers a second one.
 */
export const pluginInstallsAtom = atom<ReadonlySet<string>>(new Set<string>());

export function setPluginsListFailure(error: Error | null): void {
  store.set(pluginsListFailureAtom, error);
}

export function setInstalledPlugins(plugins: InstalledPlugin[], origin: DomainActor = "system"): void {
  // What the roaming overlay keeps on this device, recorded before anything reads the new list.
  declarePluginDeviceLocalSettings(
    Object.fromEntries(
      plugins
        .filter((plugin) => !plugin.manifestUnread)
        .map((plugin) => [
          plugin.manifest.id,
          (plugin.manifest.settings ?? []).filter((field) => field.deviceLocal === true).map((field) => field.id),
        ]),
    ),
    plugins.filter((plugin) => plugin.manifestUnread).map((plugin) => plugin.manifest.id),
  );
  store.set(installedPluginsAtom, stampEventCause([...plugins], causalActor(origin)));
}

export function updateInstalledPlugin(
  id: string,
  patch: Partial<Omit<InstalledPlugin, "manifest">>,
  origin: DomainActor = "system",
): void {
  const current = store.get(installedPluginsAtom);
  const target = current.find((plugin) => plugin.manifest.id === id);
  if (!target || Object.entries(patch).every(([key, value]) => Object.is(target[key as keyof InstalledPlugin], value)))
    return;
  setInstalledPlugins(
    current.map((plugin) => (plugin.manifest.id === id ? { ...plugin, ...patch } : plugin)),
    origin,
  );
}

// ─── Enabled state (persisted) ───────────────────────────────────────────────

const ENABLED_KEY = "read-aware-plugins-enabled";

function readEnabledMap(): Record<string, boolean> {
  try {
    const raw = localKV.getItem(ENABLED_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    return parsed as Record<string, boolean>;
  } catch {
    return {};
  }
}

/**
 * Manually dropped folders start disabled; installing through the app opts
 * in; BUILT-IN plugins default to enabled unless explicitly switched off.
 */
export function isPluginEnabled(id: string, builtin = false): boolean {
  const value = readEnabledMap()[id];
  return builtin ? value !== false : value === true;
}

export function persistPluginEnabled(id: string, enabled: boolean, origin: DomainActor = "user"): void {
  const map = readEnabledMap();
  map[id] = enabled;
  localKV.setItem(ENABLED_KEY, JSON.stringify(map), "local", causalActor(origin));
}

export function forgetPluginEnabled(id: string, origin: DomainActor = "user"): void {
  const map = readEnabledMap();
  delete map[id];
  localKV.setItem(ENABLED_KEY, JSON.stringify(map), "local", causalActor(origin));
}

// ─── Install provenance (persisted, device-local) ────────────────────────────

const INSTALL_SOURCE_KEY = "read-aware-plugins-install-source";

function readInstallSourceMap(): Record<string, PluginInstallSource> {
  try {
    const parsed: unknown = JSON.parse(localKV.getItem(INSTALL_SOURCE_KEY) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, PluginInstallSource] => entry[1] === "marketplace" || entry[1] === "local",
      ),
    );
  } catch {
    // Unreadable provenance is unknown provenance: no silent updates, never a broader grant.
    return {};
  }
}

/** Where an installed plugin's files came from; undefined when it predates provenance tracking. */
export function pluginInstallSource(id: string): PluginInstallSource | undefined {
  return readInstallSourceMap()[id];
}

export function persistPluginInstallSource(
  id: string,
  source: PluginInstallSource,
  origin: DomainActor = "user",
): void {
  const map = readInstallSourceMap();
  map[id] = source;
  localKV.setItem(INSTALL_SOURCE_KEY, JSON.stringify(map), "local", causalActor(origin));
}

export function forgetPluginInstallSource(id: string, origin: DomainActor = "user"): void {
  const map = readInstallSourceMap();
  if (!(id in map)) return;
  delete map[id];
  localKV.setItem(INSTALL_SOURCE_KEY, JSON.stringify(map), "local", causalActor(origin));
}
