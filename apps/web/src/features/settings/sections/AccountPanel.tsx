/**
 * Settings → Account, as a container: the live connection, the relay's
 * account (email, plan, usage), the account flows this page owns (sign-in,
 * sign-out, deletion, billing — `useSyncAccountFlows` binds them for the
 * host's sync flow requests too), and the purchase gate. The page itself is
 * `AccountPanelView`.
 *
 * Devices and Security are separate groups dropped into the view's `devices`
 * and `security` props here. The view shows Devices for a ReadAware account
 * and Security for any connection with an account key (a plugin backend
 * too); each group also hides itself when it has nothing to show.
 */
import { useSyncExternalStore } from "react";
import { useSetAtom } from "jotai";
import { ERR_SYNC_QUOTA } from "@read-aware/core";
import { isTauri } from "../../../platform/environment";
import { getRelayUploadLimit, subscribeSyncStatus } from "../../../platform/sync/sync-scheduler";
import { settingsSectionRequestAtom } from "../../../state/ui";
import { useExternalPurchaseAllowed } from "../hooks/useExternalPurchaseAllowed";
import { useSyncAccountFlows } from "../hooks/useSyncAccountFlows";
import { useSyncAccountInfo } from "../hooks/useSyncAccountInfo";
import { useSyncConnection } from "../hooks/useSyncConnection";
import { AccountDevicesGroup } from "./AccountDevicesGroup";
import { AccountPanelView } from "./AccountPanelView";
import { AccountSecurityGroup } from "./AccountSecurityGroup";

export function AccountPanel() {
  const sync = useSyncConnection();
  const setSectionRequest = useSetAtom(settingsSectionRequestAtom);
  const quotaBlocked =
    useSyncExternalStore(subscribeSyncStatus, getRelayUploadLimit, getRelayUploadLimit) === ERR_SYNC_QUOTA;
  // Account info (email, plan, usage) is the relay's — a transport connection
  // has no account to ask about.
  const accountInfo = useSyncAccountInfo(sync.connected && sync.connectedTransport === null, quotaBlocked);
  const purchaseAllowed = useExternalPurchaseAllowed();
  const flows = useSyncAccountFlows(sync, purchaseAllowed);

  return (
    <AccountPanelView
      supported={isTauri()}
      status={sync.status}
      profile={sync.profile}
      accountInfo={accountInfo}
      quotaBlocked={quotaBlocked}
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
      purchaseAllowed={purchaseAllowed}
      purchaseBusy={flows.purchase.working}
      onCheckout={(plan) => void flows.purchase.checkout(plan)}
      onOpenPortal={() => void flows.purchase.openPortal()}
      sync={flows.sync}
      devices={<AccountDevicesGroup />}
      security={<AccountSecurityGroup />}
    />
  );
}
