import { useState } from "react";
import { useToast } from "@read-aware/ui";
import { useTranslation } from "../../../i18n";
import { createLogger } from "../../../platform/logger";
import type { InstalledPlugin } from "../../plugins/lib/plugin-types";
import { uninstallPlugin } from "../../plugins/runtime/plugin-host";

const log = createLogger("plugins");

/** The Plugins row's uninstall: ask, confirm in a dialog, report failure as a toast. */
export function usePluginUninstall() {
  const { t } = useTranslation("plugins");
  const { toast } = useToast();
  const [pending, setPending] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const ask = (plugin: InstalledPlugin) => setPending({ id: plugin.manifest.id, name: plugin.manifest.name });

  const cancel = () => {
    if (!busy) setPending(null);
  };

  const confirm = async () => {
    if (!pending || busy) return;
    setBusy(true);
    try {
      await uninstallPlugin(pending.id);
    } catch (error) {
      log.error("plugin uninstall failed", error);
      toast({ description: t("settings.uninstallFailed"), variant: "destructive" });
    } finally {
      setBusy(false);
      setPending(null);
    }
  };

  return { pendingName: pending?.name ?? null, busy, ask, cancel, confirm };
}
