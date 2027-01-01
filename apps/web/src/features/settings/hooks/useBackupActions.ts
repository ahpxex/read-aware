import { useLayoutEffect, useRef, useState } from "react";
import { errorCode, type BackupAction } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { createLogger } from "@/platform/logger";
import { useBackupImport } from "./useBackupImport";
import { useBackupExport } from "./useBackupExport";

const log = createLogger("backup-actions");

export function useBackupActions(blocked = false) {
  const { t } = useTranslation("settings"),
    { toast } = useToast();
  const exportDialog = useBackupExport(),
    importDialog = useBackupImport();
  const [busy, setBusy] = useState(false);
  const active = useRef(false),
    lifetime = useRef<AbortController | null>(null);
  const unavailable = useRef(blocked);
  unavailable.current = blocked;
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  const run = async (action: BackupAction) => {
    if (active.current || unavailable.current) return;
    active.current = true;
    setBusy(true);
    const owner = lifetime.current;
    let restarting = false;
    try {
      const result = await (action === "import"
        ? importDialog.request(owner?.signal)
        : exportDialog.request(owner?.signal));
      // A restore receipt keeps writes paused; its dialog owns the reload.
      if (result && typeof result === "object") {
        restarting = true;
        return;
      }
      if (!result || owner?.signal.aborted) return;
      toast({ variant: "success", title: t("dataSync.noticeDone"), description: t("dataSync.exportDialog.success") });
    } catch (error) {
      log.error(`Backup ${action} failed`, error);
      if (errorCode(error) === "backup/recovery-required") restarting = true;
      if (!owner?.signal.aborted)
        toast({
          variant: "destructive",
          title: t(action === "export" ? "dataSync.failed.exportBackup" : "dataSync.failed.restoreBackup"),
          description: describeError(error).body,
        });
    } finally {
      active.current = restarting;
      if (!owner?.signal.aborted) setBusy(restarting);
    }
  };
  return { busy, run, exportDialog, importDialog };
}
