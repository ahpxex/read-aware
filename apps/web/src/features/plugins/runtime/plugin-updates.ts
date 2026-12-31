/**
 * Automatic plugin updates from the marketplace. Once a day — and right away
 * after the app itself updated or while an installed plugin is too old to run —
 * fetch the registry and update every plugin installed from the marketplace
 * with a newer release, after stopping the ones the marketplace withdrew:
 *
 * - provenance comes first: a plugin installed from a local folder or zip is
 *   never replaced by a listing that shares its id, and one installed before
 *   provenance was recorded is only announced, never replaced silently;
 * - a release this app cannot run is skipped (the installed one keeps working);
 * - a release asking for more authority than the user approved (permissions,
 *   settings access, network origins) is announced once per version and waits
 *   for consent in Settings → Plugins;
 * - anything else applies silently with the user's existing grants, without
 *   changing whether the plugin is enabled.
 */
import { getVersion } from "@tauri-apps/api/app";
import { ERR_PLUGIN_INSTALL_BUSY, ERR_PLUGIN_UPDATE_REQUIRED, errorCode } from "@read-aware/core";
import { getDefaultStore } from "jotai";
import { i18n } from "@/i18n";
import { isTauri } from "@/platform/environment";
import { localKV } from "@/platform/local-store";
import { createLogger } from "@/platform/logger";
import { pluginUpdateWidensAuthority } from "../lib/plugin-authority";
import { versionNewer } from "../lib/plugin-version";
import { showPluginToast } from "../lib/plugin-toast";
import type { InstalledPlugin } from "../lib/plugin-types";
import { pluginDisplayName } from "@/i18n/plugin-text";
import { installedPluginsAtom, pluginsListFailureAtom } from "../state/installed-plugins";
import { fetchMarketplaceRegistry, prepareMarketplaceInstall, type MarketplaceEntry } from "./marketplace";
import { updatePluginFiles, withPluginInstall } from "./plugin-host";
import { assertPluginManifestCanActivate } from "./plugin-manifest-readiness";
import { applyWithdrawnPlugins } from "./plugin-withdrawals";

const CHECK_KEY = "read-aware-plugin-update-check";
const CHECK_INTERVAL_MS = 20 * 60 * 60 * 1000;
// A failed fetch (offline, registry blocked) cools the check down for a while:
// restart-heavy sessions would otherwise re-pay the mirror timeouts on every
// launch. Short enough that connectivity coming back is noticed the same day.
const FAILURE_COOLDOWN_MS = 60 * 60 * 1000;

type CheckState = {
  at: number;
  /** Last attempt that failed to fetch the registry; 0 after a success. */
  failedAt: number;
  /** The app version of the last completed check; a different one checks at once. */
  appVersion: string | null;
  /** plugin id → last release announced as waiting for consent. */
  notified: Record<string, string>;
};

function readState(): CheckState {
  try {
    const raw = localKV.getItem(CHECK_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<CheckState>) : null;
    return {
      at: typeof parsed?.at === "number" ? parsed.at : 0,
      failedAt: typeof parsed?.failedAt === "number" ? parsed.failedAt : 0,
      appVersion: typeof parsed?.appVersion === "string" ? parsed.appVersion : null,
      notified: parsed?.notified && typeof parsed.notified === "object" ? parsed.notified : {},
    };
  } catch {
    return { at: 0, failedAt: 0, appVersion: null, notified: {} };
  }
}

const log = createLogger("plugins");

type UpdateOutcome = "updated" | "needs-consent" | "unsupported" | "busy" | "failed";

async function updateOne(plugin: InstalledPlugin, entry: MarketplaceEntry, appVersion: string): Promise<UpdateOutcome> {
  try {
    return await withPluginInstall(entry.id, async (claim): Promise<UpdateOutcome> => {
      const release = await prepareMarketplaceInstall(entry);
      try {
        assertPluginManifestCanActivate(release.manifest, { appVersion, builtin: false });
      } catch (error) {
        log.info(`marketplace release ${entry.version} of "${entry.id}" cannot run on this app yet`, error);
        return "unsupported";
      }
      if (pluginUpdateWidensAuthority(plugin.manifest, release.manifest)) return "needs-consent";
      await updatePluginFiles(plugin.manifest.id, await release.download(), "system", claim);
      return "updated";
    });
  } catch (error) {
    if (errorCode(error) === ERR_PLUGIN_INSTALL_BUSY) {
      // The reader is installing or updating it right now; that install decides the version.
      log.info(`automatic update of "${entry.id}" skipped: it is already being installed`);
      return "busy";
    }
    log.warn(`automatic update of "${entry.id}" to ${entry.version} failed`, error);
    return "failed";
  }
}

/** Runs after plugin initialization; a no-op until the interval or a trigger says otherwise. */
export async function updatePluginsFromMarketplace(): Promise<void> {
  // Installing needs the desktop shell; a plain browser has no plugins to update.
  if (!isTauri()) return;
  // Installed plugins this session could not list are unknown, not none: a
  // check now would update nothing and still count as the day's check.
  if (getDefaultStore().get(pluginsListFailureAtom)) return;
  const state = readState();
  const now = Date.now();
  const appVersion = await getVersion();
  const installed = getDefaultStore().get(installedPluginsAtom);
  const outdated = installed.some(
    (plugin) =>
      !plugin.builtin && plugin.installSource !== "local" && errorCode(plugin.error) === ERR_PLUGIN_UPDATE_REQUIRED,
  );
  const due = now - state.at >= CHECK_INTERVAL_MS || state.appVersion !== appVersion || outdated;
  if (!due || now - state.failedAt < FAILURE_COOLDOWN_MS) return;

  let registry;
  try {
    registry = await fetchMarketplaceRegistry();
  } catch (error) {
    // Offline or registry hiccup — cool down, try again later, never nag the
    // user. The warn is what separates "quiet" from "permanently broken":
    // a mirror that 404s forever shows up here on every expired cooldown.
    log.warn("plugin update check failed; cooling down", error);
    localKV.setItemAfterBackup(CHECK_KEY, JSON.stringify({ ...state, failedAt: now } satisfies CheckState));
    return;
  }

  await applyWithdrawnPlugins(registry.withdrawn);

  const t = i18n.getFixedT(null, "plugins");
  const notified = { ...state.notified };
  for (const entry of registry.entries) {
    const plugin = getDefaultStore()
      .get(installedPluginsAtom)
      .find((candidate) => candidate.manifest.id === entry.id);
    if (!plugin || plugin.builtin || plugin.installSource === "local") continue;
    if (!versionNewer(entry.version, plugin.manifest.version)) continue;
    const announce = (key: "settings.updateAvailableToast" | "settings.updateNeedsConsentToast") => {
      if (notified[entry.id] === entry.version) return;
      notified[entry.id] = entry.version;
      showPluginToast(String(t(key, { name: pluginDisplayName(entry), version: entry.version })));
    };
    if (plugin.installSource !== "marketplace") {
      // Unknown provenance: the listing may not be this plugin's publisher.
      announce("settings.updateAvailableToast");
      continue;
    }
    const outcome = await updateOne(plugin, entry, appVersion);
    if (outcome === "updated") {
      showPluginToast(
        String(t("settings.autoUpdatedToast", { name: pluginDisplayName(plugin.manifest), version: entry.version })),
      );
    } else if (outcome === "needs-consent") {
      announce("settings.updateNeedsConsentToast");
    }
  }

  localKV.setItemAfterBackup(
    CHECK_KEY,
    JSON.stringify({ at: Date.now(), failedAt: 0, appVersion, notified } satisfies CheckState),
  );
}
