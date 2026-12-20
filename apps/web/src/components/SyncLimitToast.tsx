import { useEffect, useSyncExternalStore } from "react";
import { useSetAtom } from "jotai";
import { ERR_SYNC_FILE_TOO_LARGE, ERR_SYNC_QUOTA } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { describeErrorCode, useTranslation } from "../i18n";
import { getRelayUploadLimit, subscribeSyncStatus } from "../platform/sync/sync-scheduler";
import { settingsOpenAtom, settingsSectionRequestAtom } from "../state/ui";

/**
 * Background sync runs even when settings is closed, so the moment a limit
 * stops uploads is announced once, app-wide. Subscribe only to the limit so a
 * batch of refusals or the next automatic retry cannot stack notices.
 *
 * A full library and a book too large for the plan are states, not failures:
 * the notice says what keeps working and leads to the page that shows the
 * reason (the plan on Account, the waiting books in Data & Sync). An upload
 * too large for one request is an actual failure and keeps the error tone.
 */
export function SyncLimitToast() {
  const limit = useSyncExternalStore(subscribeSyncStatus, getRelayUploadLimit);
  const { toast } = useToast();
  const { t } = useTranslation(["common", "settings"]);
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  const setSettingsSection = useSetAtom(settingsSectionRequestAtom);

  useEffect(() => {
    if (!limit) return;
    const open = (section: "account" | "dataSync") => {
      setSettingsSection(section);
      setSettingsOpen(true);
    };
    if (limit === ERR_SYNC_QUOTA || limit === ERR_SYNC_FILE_TOO_LARGE) {
      const quota = limit === ERR_SYNC_QUOTA;
      return toast({
        duration: 0,
        title: quota ? t("settings:dataSync.limitNotice.quotaTitle") : t("settings:dataSync.limitNotice.tooLargeTitle"),
        description: quota
          ? t("settings:dataSync.limitNotice.quotaBody")
          : t("settings:dataSync.limitNotice.tooLargeBody"),
        action: quota
          ? { label: t("settings:dataSync.limitNotice.seePlan"), onClick: () => open("account") }
          : { label: t("settings:dataSync.limitNotice.seeBooks"), onClick: () => open("dataSync") },
      }).dismiss;
    }
    return toast({
      variant: "destructive",
      duration: 0,
      title: t("errors.syncIncomplete"),
      description: describeErrorCode(limit)?.body,
      action: { label: t("settings:dataSync.limitNotice.seeBooks"), onClick: () => open("dataSync") },
    }).dismiss;
  }, [limit, setSettingsOpen, setSettingsSection, t, toast]);
  return null;
}
