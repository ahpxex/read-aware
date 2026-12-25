/**
 * The Sync group of the Data & Sync panel, as pure presentation: the
 * mechanics of syncing, not the account behind it. Status with Sync now, the
 * books still waiting to upload, and — only where a limit is the reason they
 * wait — the plan that would make room.
 *
 * Who is signed in, the plan and its usage, signing out and deleting the
 * account all live on the Account page; this group points there instead of
 * repeating its controls. Disconnected, it is one row that says sync is off
 * and leads to the Account page, where signing in starts.
 *
 * Plugin transports (`sync:transport`, e.g. WebDAV) are configured on the
 * plugin's own settings page (`TransportSyncGroup`). Connected through one,
 * this group shows a pointer row to that page; when the plugin is gone
 * (disabled, uninstalled), the Account page offers the disconnect.
 *
 * Split from `SyncGroup` because every interesting state here comes from
 * somewhere Storybook cannot reach — a module-level scheduler singleton, the
 * relay, and Tauri IPC. With the data as props, each state renders on its own.
 */
import type { BillingPlanId } from "@read-aware/core";
import { Button, SettingsRow } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { PurchaseChannel } from "@/platform/purchase-channel";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";
import { PendingBadge } from "../components/PendingBadge";
import { PlanOffer } from "../components/PlanOffer";
import { SettingsGroup } from "../components/SettingsGroup";
import type { SyncBacklog, SyncBookBacklogRow } from "@/features/sync";
import { contributionText } from "@/i18n/plugin-text";
import type { SyncAccountInfo } from "../hooks/useSyncAccountInfo";
import type { useSyncConnection } from "../hooks/useSyncConnection";
import { planOffer, usageMeter } from "../lib/plan-value";
import { backlogLimits } from "../lib/sync-backlog";
import { SyncBookBacklogRows, SyncStatusRow } from "./SyncConnectedRows";

type SyncGroupViewProps = {
  /** The web shell has no store and no sync — it keeps the placeholder row. */
  supported: boolean;
  status: SyncStatusSnapshot;
  /** Fetched from the relay, so quietly absent while offline. */
  accountInfo: SyncAccountInfo | null;
  backlog: SyncBacklog | null;
  /** Why the outbox counts could not be read, if they could not. */
  backlogError?: unknown;
  bookBacklog: SyncBookBacklogRow[] | null;
  /** Why the per-book backlog could not be read, if it could not. */
  bookBacklogError?: unknown;
  /** Title of the book whose blob is moving right now, if any. */
  movingBookTitle: string | null;
  onSyncNow: () => void;
  /** Jump to the Account page (sign in, sign in again, disconnect). */
  onOpenAccount: () => void;
  /** Jump to the connected transport's plugin settings page. */
  onOpenTransportSettings: (pluginId: string) => void;
  /** Who sells the plans on this device. */
  purchaseChannel: PurchaseChannel;
  /** A billing hand-off is running. */
  purchaseBusy: boolean;
  onCheckout: (plan: BillingPlanId) => void;
  onOpenPortal: () => void;
  /** The live connection: whether it is up, and through which backend. */
  sync: Pick<ReturnType<typeof useSyncConnection>, "connected" | "connectedTransport" | "transports">;
};

export function SyncGroupView({
  supported,
  status,
  accountInfo,
  backlog,
  backlogError = null,
  bookBacklog,
  bookBacklogError = null,
  movingBookTitle,
  onSyncNow,
  onOpenAccount,
  onOpenTransportSettings,
  purchaseChannel,
  purchaseBusy,
  onCheckout,
  onOpenPortal,
  sync,
}: SyncGroupViewProps) {
  const { t } = useTranslation("settings");

  if (!supported) {
    return (
      <SettingsGroup title={t("dataSync.sync")} aside={<PendingBadge>{t("dataSync.desktopBadge")}</PendingBadge>}>
        <SettingsRow borderless title={t("dataSync.syncOff.title")} description={t("dataSync.account.description")} />
      </SettingsGroup>
    );
  }

  if (!sync.connected) {
    return (
      <SettingsGroup title={t("dataSync.sync")}>
        <SettingsRow
          borderless
          title={t("dataSync.syncOff.title")}
          description={t("dataSync.syncOff.description")}
          control={
            <Button size="sm" variant="outline" onClick={onOpenAccount}>
              {t("dataSync.openAccount")}
            </Button>
          }
        />
      </SettingsGroup>
    );
  }

  // Connected through a plugin transport: the backend's label is the human
  // name of the remote. The registered transport may be absent while its
  // plugin restarts or after it was disabled; the Account page then offers
  // the disconnect, since there is no plugin page to hold it.
  const viaTransport = sync.connectedTransport;
  if (viaTransport) {
    const transportEntry = sync.transports.find((entry) => entry.ref === viaTransport.ref) ?? null;
    const pluginId = viaTransport.ref.split(":")[1] ?? viaTransport.ref;
    return (
      <SettingsGroup title={t("dataSync.sync")}>
        <SettingsRow
          borderless
          title={t("dataSync.transport.backendTitle")}
          description={
            transportEntry
              ? t("dataSync.transport.connectedVia", {
                  label: contributionText(transportEntry.label),
                  plugin: pluginId,
                })
              : t("dataSync.transport.pluginUnavailable", { plugin: pluginId })
          }
          control={
            transportEntry ? (
              <Button size="sm" variant="outline" onClick={() => onOpenTransportSettings(pluginId)}>
                {t("dataSync.transport.openPluginSettings")}
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={onOpenAccount}>
                {t("dataSync.openAccount")}
              </Button>
            )
          }
        />
      </SettingsGroup>
    );
  }

  // Only a limit the reader can see here earns a plan offer: a full library
  // (the relay refused files, or usage reached the limit) or books refused as
  // too large. Without the relay's account answer (offline) the backlog keeps
  // its plain wording and no offer is made.
  const limits = backlogLimits(bookBacklog);
  const storageFull =
    limits.quotaBlocked ||
    (accountInfo !== null &&
      usageMeter(accountInfo.blobBytesUsed, accountInfo.limits.maxAccountBlobBytes).level === "full");
  const offer =
    accountInfo === null
      ? null
      : storageFull
        ? planOffer({ kind: "storage-full" }, accountInfo, purchaseChannel)
        : limits.tooLarge
          ? planOffer({ kind: "book-too-large", bookBytes: limits.largestTooLarge }, accountInfo, purchaseChannel)
          : null;

  return (
    <SettingsGroup title={t("dataSync.sync")}>
      <SyncStatusRow
        borderless
        status={status}
        backlog={backlog}
        backlogError={backlogError}
        movingBookTitle={movingBookTitle}
        // A rejected session makes "sync now" a guaranteed 401; signing in
        // again happens on the Account page, which this control opens.
        control={
          status.state === "unauthenticated" ? (
            <Button size="sm" variant="outline" onClick={onOpenAccount}>
              {t("dataSync.openAccount")}
            </Button>
          ) : undefined
        }
        // A failure that trying again cannot pass leads to its fix: signing
        // in (again, or to the account the passphrase belongs to) and the
        // plan with its limits are both on the Account page.
        actions={{
          "open-account": { label: t("dataSync.openAccount"), onClick: onOpenAccount },
          "see-plan": { label: t("dataSync.limitNotice.seePlan"), onClick: onOpenAccount },
        }}
        onSyncNow={onSyncNow}
      />
      <SyncBookBacklogRows
        bookBacklog={bookBacklog}
        error={bookBacklogError}
        overLimit={storageFull}
        notice={
          offer && (
            <PlanOffer
              offer={offer}
              lead={storageFull ? t("dataSync.offer.storageFull") : t("dataSync.offer.bookTooLarge")}
              busy={purchaseBusy}
              onCheckout={onCheckout}
              onOpenPortal={onOpenPortal}
            />
          )
        }
      />
    </SettingsGroup>
  );
}
