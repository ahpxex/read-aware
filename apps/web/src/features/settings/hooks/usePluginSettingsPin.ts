import { useCallback } from "react";
import { useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { causalActor } from "@/platform/domain-actor";
import { IpcError } from "@/platform/ipc";
import { createLogger } from "@/platform/logger";
import { pinnedPluginSettingsAtom, setPluginSettingsPinned } from "@/features/plugins/lib/pinned-plugin-settings";

const log = createLogger("settings");

/** Whether a plugin's page is pinned to the Settings rail, and the toggle its pin button calls. */
export function usePluginSettingsPin(pluginId: string) {
  const { t } = useTranslation("plugins");
  const { toast } = useToast();
  const pinned = useAtomValue(pinnedPluginSettingsAtom).includes(pluginId);
  const toggle = useCallback(() => {
    setPluginSettingsPinned(pluginId, !pinned, causalActor("user")).catch((error: unknown) => {
      log.warn("Plugin settings pin save failed", error);
      // Native KV failures already have a global localized write-failure toast.
      if (!(error instanceof IpcError && error.command === "set_kv"))
        toast({ variant: "destructive", description: t("settings.pinFailed") });
    });
  }, [pinned, pluginId, t, toast]);
  return { pinned, toggle };
}
