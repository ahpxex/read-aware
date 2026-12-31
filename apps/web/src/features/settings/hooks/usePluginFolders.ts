import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { onAppEvent } from "@/platform/app-events";
import { createLogger } from "@/platform/logger";
import { pluginFolders, type PluginFolder, type PluginFolderSource } from "@/platform/plugin-folders";

const log = createLogger("plugin-folders");

/** Injected by stories and tests; this device's folders by default. */
export type PluginFoldersAccess = Pick<PluginFolderSource, "list" | "takeBack">;

/** The folders the reader handed to one plugin, kept current while they change, and taking one back. */
export function usePluginFolders(pluginId: string, access: PluginFoldersAccess = pluginFolders) {
  const { t } = useTranslation("plugins");
  const { toast } = useToast();
  const [folders, setFolders] = useState<PluginFolder[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // Counts the reads: only the last one is shown.
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await access.list(pluginId);
      if (request !== latest.current) return;
      setFolders(next);
      setFailed(false);
    } catch (error) {
      log.error(`reading the folders of "${pluginId}" failed`, error);
      if (request === latest.current) setFailed(true);
    }
  }, [access, pluginId]);

  useEffect(() => {
    const read = () => void refresh();
    read();
    const stop = onAppEvent("plugin-folders-changed", (event) => {
      if (event.pluginId === pluginId) read();
    });
    // The reader may have moved a folder, or plugged its disk in, meanwhile.
    window.addEventListener("focus", read);
    return () => {
      latest.current += 1;
      stop();
      window.removeEventListener("focus", read);
    };
  }, [pluginId, refresh]);

  const takeBack = async (folder: PluginFolder) => {
    if (busy) return;
    setBusy(true);
    try {
      await access.takeBack(pluginId, folder.id);
      await refresh();
    } catch (error) {
      log.error(`taking a folder back from "${pluginId}" failed`, error);
      toast({
        variant: "destructive",
        title: t("settings.folders.takeBackFailed", { name: folder.name }),
        description: describeError(error).body,
      });
    } finally {
      setBusy(false);
    }
  };
  return { folders, failed, busy, takeBack };
}
