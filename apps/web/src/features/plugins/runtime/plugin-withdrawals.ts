/** Puts the marketplace's withdrawn list into effect on the installed plugins. */
import { ERR_PLUGIN_WITHDRAWN, errorCode } from "@read-aware/core";
import { getDefaultStore } from "jotai";
import { i18n } from "@/i18n";
import { pluginDisplayName } from "@/i18n/plugin-text";
import { isPluginWithdrawn, rememberWithdrawnList, type WithdrawnList } from "../lib/withdrawn-plugins";
import { showPluginToast } from "../lib/plugin-toast";
import { installedPluginsAtom } from "../state/installed-plugins";
import { restartPlugin } from "./plugin-host";

/**
 * Remembers the list, stops what it names and says so once; a plugin taken
 * off the list starts again. The reader's own on/off choice stays as it was.
 */
export async function applyWithdrawnPlugins(withdrawn: WithdrawnList | null): Promise<void> {
  if (!withdrawn) return;
  rememberWithdrawnList(withdrawn);
  for (const { manifest, enabled, builtin, error } of getDefaultStore().get(installedPluginsAtom)) {
    if (!enabled || builtin) continue;
    const stopped = errorCode(error) === ERR_PLUGIN_WITHDRAWN;
    if (isPluginWithdrawn(manifest, withdrawn) === stopped) continue;
    await restartPlugin(manifest.id);
    if (!stopped) {
      const name = pluginDisplayName(manifest);
      showPluginToast(String(i18n.getFixedT(null, "plugins")("settings.withdrawnToast", { name })));
    }
  }
}
