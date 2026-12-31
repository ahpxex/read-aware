import { useState } from "react";
import { useToast } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { createLogger } from "@/platform/logger";
import { contributionText, type InstalledPlugin, pluginNameText, uninstallPlugin } from "@/features/plugins";
import type { PluginText } from "@read-aware/plugin-types";

const log = createLogger("plugins");

/** The Plugins row's uninstall: ask, confirm in a dialog, report failure as a toast. */
export function usePluginUninstall() {
  const { t } = useTranslation("plugins");
  const { toast } = useToast();
  // The target outlives `open`, so the dialog keeps naming the plugin while
  // it fades out after a cancel or a finished uninstall.
  const [target, setTarget] = useState<{ id: string; name: PluginText; synced: boolean } | null>(null);
  const [removeSynced, setRemoveSynced] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const ask = (plugin: InstalledPlugin) => {
    setTarget({
      id: plugin.manifest.id,
      name: pluginNameText(plugin.manifest),
      synced: Boolean(plugin.manifest.syncedCollections?.length),
    });
    setRemoveSynced(false);
    setOpen(true);
  };

  const cancel = () => {
    if (!busy) setOpen(false);
  };

  const confirm = async () => {
    if (!open || !target || busy) return;
    setBusy(true);
    try {
      await uninstallPlugin(target.id, "user", { removeSyncedDocuments: target.synced && removeSynced });
    } catch (error) {
      log.error("plugin uninstall failed", error);
      toast({
        title: t("settings.uninstallFailedTitle", { name: contributionText(target.name) }),
        description: describeError(error, { fallback: t("settings.uninstallFailed") }).body,
        variant: "destructive",
      });
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  return {
    open,
    pluginName: target ? contributionText(target.name) : "",
    busy,
    synced: target?.synced ?? false,
    removeSynced,
    setRemoveSynced,
    ask,
    cancel,
    confirm,
  };
}
