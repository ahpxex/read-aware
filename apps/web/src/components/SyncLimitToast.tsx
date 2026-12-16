import { useEffect, useSyncExternalStore } from "react";
import { useSetAtom } from "jotai";
import { ERR_SYNC_QUOTA } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { useExternalPurchaseAllowed } from "../features/settings/hooks/useExternalPurchaseAllowed";
import { describeErrorCode, useTranslation } from "../i18n";
import { getRelayUploadLimit, subscribeSyncStatus } from "../platform/sync/sync-scheduler";
import { settingsOpenAtom, settingsSectionRequestAtom } from "../state/ui";

/** Background sync runs even when settings is closed. Subscribe only to the
 * limit so a batch of refusals or the next automatic retry cannot stack toasts. */
export function SyncLimitToast() {
  const limit = useSyncExternalStore(subscribeSyncStatus, getRelayUploadLimit);
  const { toast } = useToast();
  const { t } = useTranslation(["common", "settings"]);
  const purchaseAllowed = useExternalPurchaseAllowed();
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  const setSettingsSection = useSetAtom(settingsSectionRequestAtom);

  useEffect(() => {
    if (!limit) return;
    const reason = describeErrorCode(limit)?.body;
    const upgrade = limit === ERR_SYNC_QUOTA && purchaseAllowed;
    return toast({
      variant: "destructive",
      duration: 0,
      title: t("errors.syncIncomplete"),
      description: upgrade ? `${reason} ${t("errors.syncQuotaUpgrade")}` : reason,
      action: {
        // The plan row owns tier eligibility, upgrade and subscription management.
        label: t("settings:dataSync.transport.openDataSync"),
        onClick: () => {
          setSettingsSection("dataSync");
          setSettingsOpen(true);
        },
      },
    }).dismiss;
  }, [limit, purchaseAllowed, setSettingsOpen, setSettingsSection, t, toast]);
  return null;
}
