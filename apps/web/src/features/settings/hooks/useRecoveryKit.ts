/**
 * The recovery kit's actions for the settings surfaces that offer it — the
 * last step of a first device's connect, and the Account page's security
 * group: save the kit through the save panel, copy the key, show it on
 * request. Whether the kit was kept comes from `platform/sync/recovery-kit`
 * (a roaming record), so every surface and every device reads one answer.
 *
 * The recovery key is read from the device's secret store at the moment an
 * action needs it; only an explicit "show" keeps it in React state, and only
 * until hidden or unmounted.
 */
import { useState, useSyncExternalStore } from "react";
import { useToast } from "@read-aware/ui";
import { describeError, formatDate, useTranslation } from "../../../i18n";
import { exportTextFile } from "../../../platform/export-file";
import { createLogger } from "../../../platform/logger";
import {
  currentRecoveryKey,
  getRecoveryKitSnapshot,
  markRecoveryKitKept,
  subscribeRecoveryKit,
  type RecoveryKitKeptVia,
} from "../../../platform/sync/recovery-kit";
import { recoveryKitFilename, recoveryKitText } from "../lib/recovery-kit-file";

const log = createLogger("sync");

/**
 * @param accountLabel What the kit says it opens: the account's email, or a
 *   sync server's name. Null leaves the line out (the relay has not said yet).
 */
export function useRecoveryKit(accountLabel: string | null) {
  const { t } = useTranslation("settings");
  const { toast } = useToast();
  const state = useSyncExternalStore(subscribeRecoveryKit, getRecoveryKitSnapshot, getRecoveryKitSnapshot);
  const [saving, setSaving] = useState(false);
  const [revealed, setRevealed] = useState<string | null>(null);

  const failure = (error: unknown, fallback: string) =>
    toast({
      variant: "destructive",
      title: t("dataSync.noticeError"),
      description: describeError(error, { fallback }).body,
    });

  const keep = async (via: RecoveryKitKeptVia) => {
    try {
      await markRecoveryKitKept(via);
    } catch (error) {
      // The key is already where the reader put it; only the reminder state
      // failed to save, and the next visit asks again — say so, don't hide it.
      log.error("recording the kept recovery kit failed", error);
      failure(error, t("recoveryKit.recordFailed"));
    }
  };

  /** Save the kit through the save panel. True when a file was written. */
  const save = async (): Promise<boolean> => {
    const recoveryKey = currentRecoveryKey();
    if (!recoveryKey || saving) return false;
    setSaving(true);
    try {
      const now = new Date();
      const content = recoveryKitText(
        {
          title: t("recoveryKit.file.title"),
          accountLine: (account) => t("recoveryKit.file.account", { account }),
          keyLine: (recoveryKey) => t("recoveryKit.file.key", { recoveryKey }),
          dateLine: (date) => t("recoveryKit.file.date", { date }),
          instructions: [t("recoveryKit.file.use"), t("recoveryKit.file.keepSafe")],
        },
        { account: accountLabel, recoveryKey, date: formatDate(now, { dateStyle: "long" }) },
      );
      const written = await exportTextFile({
        filename: recoveryKitFilename(now),
        content,
        mimeType: "text/plain;charset=utf-8",
      });
      if (!written) return false;
      await keep("file");
      toast({ variant: "success", title: t("dataSync.noticeDone"), description: t("recoveryKit.saved") });
      return true;
    } catch (error) {
      log.error("recovery kit save failed", error);
      failure(error, t("recoveryKit.saveFailed"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** Copy the key (for a password manager). True when it reached the clipboard. */
  const copy = async (): Promise<boolean> => {
    const recoveryKey = currentRecoveryKey();
    if (!recoveryKey) return false;
    try {
      await navigator.clipboard.writeText(recoveryKey);
    } catch (error) {
      log.error("recovery key copy failed", error);
      failure(error, t("recoveryKit.copyFailed"));
      return false;
    }
    await keep("copy");
    toast({ variant: "success", title: t("dataSync.noticeDone"), description: t("recoveryKit.copied") });
    return true;
  };

  return {
    /** A connected account's key is on this device. */
    available: state.available,
    kept: state.kept,
    saving,
    save,
    copy,
    /** The key, while the reader asked to see it; null otherwise. */
    revealed,
    reveal: () => setRevealed(currentRecoveryKey()),
    hide: () => setRevealed(null),
  };
}
