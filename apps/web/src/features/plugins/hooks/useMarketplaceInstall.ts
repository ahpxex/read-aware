import { getDefaultStore, useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";
import { describePluginInstallFailure } from "../lib/install-failure";
import { pluginDisplayName } from "@/i18n/plugin-text";
import { prepareMarketplaceInstall, type MarketplaceEntry } from "../runtime/marketplace";
import { withPluginInstall } from "../runtime/plugin-host";
import { installedPluginsAtom, pluginInstallsAtom } from "../state/installed-plugins";
import { requestInstallConsent } from "../state/install-consent";

const log = createLogger("plugins");

/**
 * Install or update one marketplace entry: fetch its real manifest, ask for
 * consent (permissions and book access), then download and install. Shared by
 * the marketplace list and the update action on an outdated installed plugin.
 * Which plugins are being installed is the host's (`pluginInstallsAtom`), so
 * every view that offers an install shows the same one in progress.
 */
export function useMarketplaceInstall(books: Array<{ id: string; title: string }>) {
  const { t } = useTranslation("plugins");
  const { toast } = useToast();
  const installing = useAtomValue(pluginInstallsAtom);

  async function install(entry: MarketplaceEntry): Promise<void> {
    try {
      await withPluginInstall(entry.id, async (claim) => {
        const { manifest, complete } = await prepareMarketplaceInstall(entry);
        const consent = await requestInstallConsent(manifest, undefined, books);
        if (!consent.approved) return;
        const update = getDefaultStore()
          .get(installedPluginsAtom)
          .some((plugin) => plugin.manifest.id === manifest.id);
        const plugin = await complete(consent.grant, claim);
        const name = pluginDisplayName(plugin.manifest);
        toast({
          // An update keeps whether the plugin runs, so only an install says it is enabled.
          description: update
            ? t("settings.autoUpdatedToast", { name, version: plugin.manifest.version })
            : t("settings.installedToast", { name }),
          variant: "success",
        });
      });
    } catch (error) {
      log.error("marketplace install failed", error);
      toast({ description: describePluginInstallFailure(error), variant: "destructive" });
    }
  }

  return { installing, install };
}
