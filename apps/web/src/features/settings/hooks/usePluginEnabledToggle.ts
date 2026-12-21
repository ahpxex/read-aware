import { useCallback } from "react";
import { useToast } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { createLogger } from "@/platform/logger";
import { pluginDisplayName, setPluginEnabled, type InstalledPlugin } from "@/features/plugins";

const log = createLogger("plugins");

/**
 * The Plugins row's on/off toggle: turns the plugin on or off at once (no
 * restart), and reports a change the host refused or could not finish.
 */
export function usePluginEnabledToggle() {
  const { t } = useTranslation(["plugins", "common"]);
  const { toast } = useToast();
  return useCallback(
    (plugin: InstalledPlugin, enabled: boolean) => {
      const name = pluginDisplayName(plugin.manifest);
      setPluginEnabled(plugin.manifest.id, enabled).catch((error: unknown) => {
        log.error(`turning "${plugin.manifest.id}" ${enabled ? "on" : "off"} failed`, error);
        toast({
          variant: "destructive",
          title: t(enabled ? "settings.enableFailed" : "settings.disableFailed", { name }),
          description: describeError(error).body,
        });
      });
    },
    [t, toast],
  );
}
