/**
 * Settings → Account, as pure presentation. In reading order: who is signed
 * in (and signing out of this device) with the space their books take, the plan, the account's devices,
 * its security, and a quiet place at the bottom to delete it.
 *
 * Signed out, the page is a short case for an account — the library on every
 * device, end-to-end encrypted — and one button into the existing sign-in
 * dialog. Synced through a plugin transport (e.g. WebDAV), the page says so
 * and points to that plugin's settings: plans and usage belong to ReadAware
 * accounts only.
 *
 * Devices and Security are composition points: the page renders whatever
 * groups its container passes as `devices` and `security`, only for a signed-in
 * ReadAware account, and nothing in their place otherwise.
 *
 * Split from `AccountPanel` because every interesting state comes from
 * somewhere Storybook cannot reach — the scheduler, the relay, Tauri IPC.
 */
import type { ReactNode } from "react";
import type { BillingPlanId } from "@read-aware/core";
import { Button, Dialog, InlineError, Plate, SettingsGroup, SettingsRow } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { PurchaseChannel } from "@/platform/purchase-channel";
import { contributionText } from "@/i18n/plugin-text";
import type { SyncProfile } from "@/platform/sync/sync-store";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";
import { DevicesPicture } from "../components/DevicesPicture";
import { SettingsOpening } from "../components/SettingsOpening";
import { SettingsPage } from "../components/SettingsPage";
import type { SyncAccountInfo } from "../hooks/useSyncAccountInfo";
import type { useSyncConnection } from "../hooks/useSyncConnection";
import type { QuotaBlock } from "../lib/plan-value";
import { AccountPlanGroup, AccountStorageMeter } from "./AccountPlanGroup";
import { SyncConnectDialog } from "./SyncConnectDialog";
import { SyncDisconnectDialog } from "./SyncDisconnectDialog";

/**
 * Why the account's plan and usage are not shown although the relay was
 * asked: this device is offline (they show once it is back), the relay no
 * longer honours this device's session, or the read failed for another
 * reason (`message` is localized; `retryable` per describeError).
 */
export type AccountUnavailable =
  { kind: "offline" } | { kind: "signedOut" } | { kind: "failed"; message: string; retryable: boolean };

export type AccountPanelViewProps = {
  /** The web shell has no store and no sync: the page explains where accounts live. */
  supported: boolean;
  status: SyncStatusSnapshot;
  profile: SyncProfile | null;
  /** Fetched from the relay; null until it answers. */
  accountInfo: SyncAccountInfo | null;
  /** Why the relay's answer is missing, once asking it failed. */
  accountUnavailable?: AccountUnavailable | null;
  /** Ask the relay for the account again. */
  onRetryAccount?: () => void;
  /** Which ceiling the relay is refusing uploads against, if any. */
  quotaBlock: QuotaBlock;
  connectOpen: boolean;
  onConnectOpenChange: (open: boolean) => void;
  /** Signing out of this device (the connection's disconnect). */
  disconnectOpen: boolean;
  onDisconnectOpenChange: (open: boolean) => void;
  onDisconnect: () => void;
  /**
   * Account deletion (Apple guideline 5.1.1(v): in-app account creation
   * demands in-app deletion). Absent for plugin-transport connections — a
   * WebDAV remote has no ReadAware account to delete.
   */
  deleteAccountOpen: boolean;
  onDeleteAccountOpenChange: (open: boolean) => void;
  /** Locks the confirmations while an account action is running. */
  accountBusy: boolean;
  onDeleteAccount: () => void;
  /** Jump to the connected transport's plugin settings page. */
  onOpenTransportSettings: (pluginId: string) => void;
  /** Who sells the plans on this device. */
  purchaseChannel: PurchaseChannel;
  /** A billing hand-off is running. */
  purchaseBusy: boolean;
  onCheckout: (plan: BillingPlanId) => void;
  onOpenPortal: () => void;
  /** Handed straight to the connect dialog, which drives the sign-in flow. */
  sync: ReturnType<typeof useSyncConnection>;
  /** The account's devices group, under Plan & usage. ReadAware accounts only. */
  devices?: ReactNode;
  /**
   * The account's security group (its recovery kit), under Devices — or,
   * synced through a plugin, under the pointer to the plugin's page: that
   * connection has an account key to keep too.
   */
  security?: ReactNode;
};

export function AccountPanelView(props: AccountPanelViewProps) {
  const { t } = useTranslation("settings");
  return (
    <SettingsPage title={t("dataSync.accountPage.title")} opening={<AccountOpening {...props} />}>
      <AccountPanelBody {...props} />
      {/* The connect dialog sits beside the page's states rather than inside
          one: connecting flips the page from the pitch to the signed-in
          account, and the dialog's last step — a first device's recovery
          kit — comes after that flip, so it keeps its place and state across
          it. Signed in, it is the re-login for a rejected session (or a
          deep-linked token). */}
      {props.supported && (
        <SyncConnectDialog
          open={props.connectOpen}
          onClose={() => props.onConnectOpenChange(false)}
          sync={props.sync}
        />
      )}
    </SettingsPage>
  );
}

/** The connected transport as the page names it: its registration, absent while its plugin is off or gone, and the plugin. */
function transportOf(sync: AccountPanelViewProps["sync"]) {
  const via = sync.connectedTransport;
  if (!via) return null;
  return {
    entry: sync.transports.find((entry) => entry.ref === via.ref) ?? null,
    pluginId: via.ref.split(":")[1] ?? via.ref,
  };
}

/** Who is signed in, in one sentence, and the way in or out. */
function AccountOpening({
  supported,
  status,
  profile,
  accountInfo,
  accountUnavailable = null,
  quotaBlock,
  onConnectOpenChange,
  onDisconnectOpenChange,
  onOpenTransportSettings,
  sync,
}: AccountPanelViewProps) {
  const { t } = useTranslation("settings");
  if (!supported)
    return (
      <SettingsOpening says={t("dataSync.accountPage.pitch.title")} means={t("dataSync.accountPage.unsupported")} />
    );

  if (!sync.connected)
    return (
      <SettingsOpening says={t("dataSync.accountPage.pitch.title")} means={t("dataSync.accountPage.pitch.body")}>
        <div className="mt-4">
          <Button size="sm" onClick={() => onConnectOpenChange(true)}>
            {t("dataSync.connectAccount")}
          </Button>
        </div>
        <p className="mt-3 font-sans text-caption text-fg-subtle">{t("dataSync.accountPage.pitch.free")}</p>
      </SettingsOpening>
    );

  // Synced through a plugin transport: the plugin's page holds its connection,
  // status and Sync now. Without a registered transport (the plugin is off or
  // gone) nothing else can tear the binding down, so the disconnect is here.
  const transport = transportOf(sync);
  if (transport)
    return transport.entry ? (
      <SettingsOpening
        says={t("dataSync.accountPage.transport.title", { label: contributionText(transport.entry.label) })}
        means={t("dataSync.accountPage.transport.description", { plugin: transport.pluginId })}
        control={
          <Button size="xs" variant="outline" onClick={() => onOpenTransportSettings(transport.pluginId)}>
            {t("dataSync.transport.openPluginSettings")}
          </Button>
        }
      />
    ) : (
      <SettingsOpening
        says={t("dataSync.accountPage.transport.titleUnavailable")}
        means={t("dataSync.accountPage.transport.unavailable", { plugin: transport.pluginId })}
        control={
          <Button size="xs" variant="outline" onClick={() => onDisconnectOpenChange(true)}>
            {t("dataSync.connected.disconnect")}
          </Button>
        }
      />
    );

  // The scheduler learns of a dead session from a cycle; reading the account
  // may learn it first. Either way, signing in again is what helps.
  const sessionRejected = status.state === "unauthenticated" || accountUnavailable?.kind === "signedOut";
  // The email is the human name of the account; the opaque id only appears
  // while the relay hasn't answered yet (offline), shortened to stay legible.
  const accountLabel = accountInfo?.email ?? `${(profile?.remoteAccountId ?? "").slice(0, 8)}…`;

  return (
    <SettingsOpening
      says={accountLabel}
      means={
        sessionRejected
          ? t("dataSync.accountPage.identity.sessionEnded")
          : !accountInfo && accountUnavailable?.kind === "offline"
            ? t("dataSync.accountPage.identity.offline")
            : t("dataSync.accountPage.identity.signedIn")
      }
      control={
        <>
          {sessionRejected && (
            <Button size="xs" onClick={() => onConnectOpenChange(true)}>
              {t("dataSync.reauth.action")}
            </Button>
          )}
          <Button size="xs" variant="outline" onClick={() => onDisconnectOpenChange(true)}>
            {t("dataSync.accountPage.identity.signOut")}
          </Button>
        </>
      }
    >
      {accountInfo && <AccountStorageMeter account={accountInfo} quotaBlock={quotaBlock} />}
    </SettingsOpening>
  );
}

function AccountPanelBody({
  supported,
  accountInfo,
  accountUnavailable = null,
  onRetryAccount,
  quotaBlock,
  disconnectOpen,
  onDisconnectOpenChange,
  onDisconnect,
  deleteAccountOpen,
  onDeleteAccountOpenChange,
  accountBusy,
  onDeleteAccount,
  purchaseChannel,
  purchaseBusy,
  onCheckout,
  onOpenPortal,
  sync,
  devices,
  security,
}: AccountPanelViewProps) {
  const { t } = useTranslation(["settings", "common"]);
  if (!supported) return null;
  if (!sync.connected)
    return (
      <Plate flush>
        <DevicesPicture />
      </Plate>
    );

  const signOutDialog = (
    <SyncDisconnectDialog
      kind={sync.connectedTransport ? "transport" : "account"}
      open={disconnectOpen}
      busy={sync.busy || accountBusy}
      onClose={() => onDisconnectOpenChange(false)}
      onConfirm={onDisconnect}
    />
  );
  if (sync.connectedTransport)
    return (
      <>
        {security}
        {signOutDialog}
      </>
    );

  return (
    <>
      {/* Fetched from the relay: absent while it loads and while offline (the
          first sentence says when it shows); a read that failed says why. */}
      {!accountInfo && accountUnavailable?.kind === "failed" && (
        <SettingsGroup title={t("dataSync.plan.title")}>
          <Plate.Block>
            <InlineError
              compact
              onRetry={accountUnavailable.retryable ? onRetryAccount : undefined}
              retryLabel={t("common:errorBoundary.retry")}
            >
              {accountUnavailable.message}
            </InlineError>
          </Plate.Block>
        </SettingsGroup>
      )}
      {accountInfo && (
        <AccountPlanGroup
          account={accountInfo}
          quotaBlock={quotaBlock}
          purchaseChannel={purchaseChannel}
          purchaseBusy={purchaseBusy}
          onCheckout={onCheckout}
          onOpenPortal={onOpenPortal}
        />
      )}

      {devices}
      {security}

      <SettingsGroup title={t("dataSync.accountPage.manage")}>
        <SettingsRow
          title={t("dataSync.accountPage.delete.title")}
          description={t("dataSync.accountPage.delete.description")}
          control={
            <Button size="xs" variant="danger-outline" onClick={() => onDeleteAccountOpenChange(true)}>
              {t("dataSync.deleteAccount.action")}
            </Button>
          }
        />
      </SettingsGroup>

      {signOutDialog}
      <Dialog
        open={deleteAccountOpen}
        onClose={() => {
          if (!accountBusy) onDeleteAccountOpenChange(false);
        }}
        title={t("dataSync.deleteAccount.title")}
      >
        <div className="space-y-4">
          <p>{t("dataSync.deleteAccount.body")}</p>
          {/* Only paying accounts hear about billing; the relay cancels the
              subscription in the same request. */}
          {accountInfo?.hasBilling && <p>{t("dataSync.deleteAccount.billingNote")}</p>}
          {/* Only the reader can end an App Store subscription. */}
          {accountInfo?.planSource === "app-store" && (
            <div className="space-y-2">
              <p>{t("dataSync.deleteAccount.appStoreNote")}</p>
              <Button variant="outline" size="sm" disabled={purchaseBusy || accountBusy} onClick={onOpenPortal}>
                {t("dataSync.billing.manage")}
              </Button>
            </div>
          )}
          <p>{t("dataSync.deleteAccount.localNote")}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" disabled={accountBusy} onClick={() => onDeleteAccountOpenChange(false)}>
              {t("dataSync.connected.cancel")}
            </Button>
            <Button variant="danger" size="sm" disabled={accountBusy} onClick={onDeleteAccount}>
              {accountBusy ? t("dataSync.working") : t("dataSync.deleteAccount.confirm")}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
