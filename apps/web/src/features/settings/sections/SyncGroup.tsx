/**
 * The Data & Sync panel's Sync group, as a container: the live connection,
 * the outbox backlogs, the relay's account numbers (only to tell whether a
 * limit is why books wait), and the billing hand-off a plan offer starts. The
 * rows themselves are `SyncGroupView`; the account itself is the Account page.
 */
import { useSetAtom } from "jotai";
import { useSyncExternalStore } from "react";
import { useToast } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { describeSyncNowFailure } from "../lib/sync-failure-copy";
import { isTauri } from "@/platform/environment";
import { createLogger } from "@/platform/logger";
import { getRelayUploadLimit, subscribeSyncStatus } from "@/platform/sync/sync-scheduler";
import { settingsSectionRequestAtom } from "@/state/ui";
import { useBlobBookTitle, useSyncBacklog, useSyncBookBacklog } from "@/features/sync";
import { useExternalPurchaseAllowed } from "../hooks/useExternalPurchaseAllowed";
import { usePlanPurchase } from "../hooks/usePlanPurchase";
import { useSyncAccountInfo } from "../hooks/useSyncAccountInfo";
import { useSyncConnection } from "../hooks/useSyncConnection";
import { quotaBlockOf } from "../lib/plan-value";
import { SyncGroupView } from "./SyncGroupView";

const log = createLogger("sync");

export function SyncGroup() {
  const { t } = useTranslation("settings");
  const { toast } = useToast();
  const sync = useSyncConnection();
  const setSectionRequest = useSetAtom(settingsSectionRequestAtom);

  const backlog = useSyncBacklog(sync.connected);
  const bookBacklog = useSyncBookBacklog(sync.connected);
  const uploadLimit = useSyncExternalStore(subscribeSyncStatus, getRelayUploadLimit, getRelayUploadLimit);
  // Account numbers are the relay's — a transport connection has no account.
  const accountInfo = useSyncAccountInfo(sync.connected && sync.connectedTransport === null, quotaBlockOf(uploadLimit));
  const purchaseAllowed = useExternalPurchaseAllowed();
  const purchase = usePlanPurchase(purchaseAllowed);
  const movingBookTitle = useBlobBookTitle(
    sync.status.state === "syncing" ? (sync.status.progress?.blobKey ?? null) : null,
  );

  const handleSyncNow = async () => {
    try {
      await sync.requestSyncNow();
    } catch (error) {
      log.error("manual sync failed", error);
      // The app-wide limit notice also covers manual event quota refusals.
      if (getRelayUploadLimit()) return;
      toast({
        variant: "destructive",
        title: t("dataSync.noticeError"),
        description: describeSyncNowFailure(error, "relay", t("dataSync.syncStatus.error")),
      });
    }
  };

  return (
    <SyncGroupView
      // The web shell has no store and no sync — keep the pre-sync placeholder.
      supported={isTauri()}
      status={sync.status}
      accountInfo={accountInfo}
      backlog={backlog.value}
      backlogError={backlog.error}
      bookBacklog={bookBacklog.value}
      bookBacklogError={bookBacklog.error}
      movingBookTitle={movingBookTitle}
      onSyncNow={() => void handleSyncNow()}
      onOpenAccount={() => setSectionRequest("account")}
      // A transport's own page is a real settings section (`plugin:<id>`),
      // so the pointer row is a section jump, not a nested dialog.
      onOpenTransportSettings={(pluginId) => setSectionRequest(`plugin:${pluginId}`)}
      purchaseAllowed={purchaseAllowed}
      purchaseBusy={purchase.working}
      onCheckout={(plan) => void purchase.checkout(plan)}
      onOpenPortal={() => void purchase.openPortal()}
      sync={sync}
    />
  );
}
