import { useCallback } from "react";
import { useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { causalActor } from "@/platform/domain-actor";
import { isReportedLocalWriteFailure } from "@/platform/local-store";
import { createLogger } from "@/platform/logger";
import { pinnedPluginSettingsAtom, setPluginSettingsPinned } from "@/features/plugins";

const log = createLogger("settings");

/** Whether a plugin's page is pinned to the Settings rail, and the toggle its pin button calls. */
export function usePluginSettingsPin(pluginId: string) {
  const { t } = useTranslation("plugins");
  const { toast } = useToast();
  const pinned = useAtomValue(pinnedPluginSettingsAtom).includes(pluginId);
  const toggle = useCallback(() => {
    setPluginSettingsPinned(pluginId, !pinned, causalActor("user")).catch((error: unknown) => {
      log.warn("Plugin settings pin save failed", error);
      // A failure the store reported itself already has its toast.
      if (!isReportedLocalWriteFailure(error)) toast({ variant: "destructive", description: t("settings.pinFailed") });
    });
  }, [pinned, pluginId, t, toast]);
  return { pinned, toggle };
}
