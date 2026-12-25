/**
 * Settings → Account, as a container: the live connection, the relay's
 * account (email, plan, usage), the account flows this page owns (sign-in,
 * sign-out, deletion, billing — `useSyncAccountFlows` binds them for the
 * host's sync flow requests too). The page itself is `AccountPanelView`.
 *
 * Devices and Security are separate groups dropped into the view's `devices`
 * and `security` props here. The view shows Devices for a ReadAware account
 * and Security for any connection with an account key (a plugin backend
 * too); each group also hides itself when it has nothing to show.
 */
import { useSyncExternalStore } from "react";
import { useSetAtom } from "jotai";
import { isTauri } from "@/platform/environment";
import { purchaseChannel } from "@/platform/purchase-channel";
import { getRelayUploadLimit, subscribeSyncStatus } from "@/platform/sync/sync-scheduler";
import { settingsSectionRequestAtom } from "@/state/ui";
import { useSyncAccountFlows } from "../hooks/useSyncAccountFlows";
import { ERR_SYNC_NETWORK, ERR_SYNC_UNAUTHORIZED } from "@read-aware/core";
import { describeError, describeSyncErrorCode, useTranslation } from "@/i18n";
import { classifySyncError } from "@/platform/sync/classify-sync-error";
import { retrySyncAccountInfo, useSyncAccountInfo, useSyncAccountInfoFailure } from "../hooks/useSyncAccountInfo";
import { useSyncConnection } from "../hooks/useSyncConnection";
import { quotaBlockOf } from "../lib/plan-value";
import { AccountDevicesGroup } from "./AccountDevicesGroup";
import { AccountPanelView, type AccountUnavailable } from "./AccountPanelView";
import { AccountSecurityGroup } from "./AccountSecurityGroup";

/**
 * Why the account could not be read, in the words the sync status uses for
 * the same cause: offline (the page says when it shows), a session the relay
 * no longer honours (sign in again), or anything else with its own copy.
 */
function accountUnavailableOf(error: unknown, fallback: string): AccountUnavailable | null {
  if (error === null) return null;
  const code = classifySyncError(error);
  if (code === ERR_SYNC_NETWORK) return { kind: "offline" };
  if (code === ERR_SYNC_UNAUTHORIZED) return { kind: "signedOut" };
  const failure = describeSyncErrorCode(code ?? undefined, "relay") ?? describeError(error, { fallback });
  return { kind: "failed", message: failure.body, retryable: failure.retryable };
}

export function AccountPanel() {
  const { t } = useTranslation("settings");
  const sync = useSyncConnection();
  const setSectionRequest = useSetAtom(settingsSectionRequestAtom);
  const quotaBlock = quotaBlockOf(useSyncExternalStore(subscribeSyncStatus, getRelayUploadLimit, getRelayUploadLimit));
  // Account info (email, plan, usage) is the relay's — a transport connection
  // has no account to ask about.
  const relayAccount = sync.connected && sync.connectedTransport === null;
  const accountInfo = useSyncAccountInfo(relayAccount, quotaBlock);
  const accountFailure = useSyncAccountInfoFailure(relayAccount);
  const flows = useSyncAccountFlows(sync);

  return (
    <AccountPanelView
      supported={isTauri()}
      status={sync.status}
      profile={sync.profile}
      accountInfo={accountInfo}
      accountUnavailable={accountUnavailableOf(accountFailure, t("dataSync.plan.loadFailed"))}
      onRetryAccount={() => void retrySyncAccountInfo()}
      quotaBlock={quotaBlock}
      connectOpen={flows.connectOpen}
      onConnectOpenChange={flows.setConnectOpen}
      disconnectOpen={flows.disconnectOpen}
      onDisconnectOpenChange={flows.setDisconnectOpen}
      onDisconnect={() => void flows.disconnect()}
      deleteAccountOpen={flows.deleteAccountOpen}
      onDeleteAccountOpenChange={flows.setDeleteAccountOpen}
      accountBusy={flows.working}
      onDeleteAccount={() => void flows.deleteAccount()}
      // A transport's own page is a real settings section (`plugin:<id>`).
      onOpenTransportSettings={(pluginId) => setSectionRequest(`plugin:${pluginId}`)}
      purchaseChannel={purchaseChannel()}
      purchaseBusy={flows.purchase.working}
      onCheckout={(plan) => void flows.purchase.checkout(plan)}
      onOpenPortal={() => void flows.purchase.openPortal()}
      sync={flows.sync}
      devices={<AccountDevicesGroup />}
      security={<AccountSecurityGroup />}
    />
  );
}
