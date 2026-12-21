/**
 * The Sync group on a plugin's own settings page, as pure presentation — the
 * whole user-facing surface of a `sync:transport` contribution (WebDAV, …).
 *
 * Three states, one group:
 *  - not connected: one row per transport the plugin registers, each with its
 *    Connect button (the passphrase ritual is `TransportConnectDialog`);
 *  - connected through one of this plugin's transports: Backend / Status /
 *    Books / E2E rows — the same grammar as the relay's group, minus account
 *    and plan, plus the reminder that a transport only syncs on request;
 *  - connected elsewhere (the relay, another plugin): a pointer to the
 *    Account page, where that binding is signed out of, because one profile
 *    holds exactly one sync binding.
 */
import { Button, SettingsRow } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";
import type { RegisteredSyncTransport } from "@/platform/sync/transport-registry";
import { SettingsGroup } from "../components/SettingsGroup";
import type { SyncBacklog, SyncBookBacklogRow } from "@/features/sync";
import { contributionText } from "@/i18n/plugin-text";
import type { useSyncConnection } from "../hooks/useSyncConnection";
import { SyncBookBacklogRows, SyncDisconnectDialog, SyncStatusRow } from "./SyncConnectedRows";
import { TransportConnectDialog } from "./TransportConnectDialog";

type TransportSyncGroupViewProps = {
  /** The plugin's own registrations — what this page may connect. */
  transports: RegisteredSyncTransport[];
  status: SyncStatusSnapshot;
  backlog: SyncBacklog | null;
  /** Why the outbox counts could not be read, if they could not. */
  backlogError?: unknown;
  bookBacklog: SyncBookBacklogRow[] | null;
  /** Why the per-book backlog could not be read, if it could not. */
  bookBacklogError?: unknown;
  /** Title of the book whose blob is moving right now, if any. */
  movingBookTitle: string | null;
  /**
   * Connecting opens the transport on the plugin's saved settings; while the
   * plugin's data is being updated its settings form holds edits unsaved, so
   * Connect waits for the update to end.
   */
  connectDisabled?: boolean;
  /** Registry ref of the transport whose connect dialog is open; null = none. */
  connectRef: string | null;
  onConnectRefChange: (ref: string | null) => void;
  disconnectOpen: boolean;
  onDisconnectOpenChange: (open: boolean) => void;
  /** Locks the disconnect confirmation while the teardown runs. */
  working: boolean;
  onSyncNow: () => void;
  onDisconnect: () => void;
  /** Jump to the Account page, which signs out of the other binding. */
  onOpenAccount: () => void;
  /** Handed to the connect dialog, which drives the passphrase ritual. */
  sync: ReturnType<typeof useSyncConnection>;
};

export function TransportSyncGroupView(props: TransportSyncGroupViewProps) {
  // The connect dialog sits beside the rows rather than inside the
  // disconnected group: connecting flips the rows, and the dialog's last step
  // — a first device's recovery kit — comes after that flip.
  const dialogTransport = props.transports.find((entry) => entry.ref === props.connectRef) ?? null;
  return (
    <>
      <TransportSyncRows {...props} />
      <TransportConnectDialog
        transport={dialogTransport}
        onClose={() => props.onConnectRefChange(null)}
        sync={props.sync}
      />
    </>
  );
}

function TransportSyncRows({
  transports,
  status,
  backlog,
  backlogError = null,
  bookBacklog,
  bookBacklogError = null,
  movingBookTitle,
  connectDisabled = false,
  onConnectRefChange,
  disconnectOpen,
  onDisconnectOpenChange,
  working,
  onSyncNow,
  onDisconnect,
  onOpenAccount,
  sync,
}: TransportSyncGroupViewProps) {
  const { t } = useTranslation("settings");
  const connectedHere = sync.connectedTransport
    ? (transports.find((entry) => entry.ref === sync.connectedTransport!.ref) ?? null)
    : null;

  if (sync.connected && !connectedHere) {
    return (
      <SettingsGroup title={t("dataSync.sync")}>
        <SettingsRow
          borderless
          title={t("dataSync.transport.backendTitle")}
          description={t("dataSync.transport.otherBackend")}
          control={
            <Button size="sm" variant="outline" onClick={onOpenAccount}>
              {t("dataSync.openAccount")}
            </Button>
          }
        />
      </SettingsGroup>
    );
  }

  if (!connectedHere) {
    return (
      <SettingsGroup title={t("dataSync.sync")}>
        {transports.map((transport, index) => (
          <SettingsRow
            key={transport.ref}
            borderless={index === 0}
            title={contributionText(transport.label)}
            description={t("dataSync.transport.description", { plugin: transport.pluginId })}
            control={
              <Button size="sm" disabled={connectDisabled} onClick={() => onConnectRefChange(transport.ref)}>
                {t("dataSync.transport.connect")}
              </Button>
            }
          />
        ))}
      </SettingsGroup>
    );
  }

  return (
    <SettingsGroup title={t("dataSync.sync")}>
      <SettingsRow
        borderless
        title={t("dataSync.transport.backendTitle")}
        description={`${contributionText(connectedHere.label)} · ${sync.connectedTransport!.endpointId}`}
        control={
          <Button size="sm" variant="ghost" onClick={() => onDisconnectOpenChange(true)}>
            {t("dataSync.connected.disconnect")}
          </Button>
        }
      />
      <SyncStatusRow
        status={status}
        backlog={backlog}
        backlogError={backlogError}
        movingBookTitle={movingBookTitle}
        hint={t("dataSync.transport.manualHint")}
        onSyncNow={onSyncNow}
      />
      <SyncBookBacklogRows backend="transport" bookBacklog={bookBacklog} error={bookBacklogError} />
      <SettingsRow title={t("dataSync.e2e.title")} description={t("dataSync.e2e.active")} />
      <SyncDisconnectDialog
        open={disconnectOpen}
        busy={sync.busy || working}
        onClose={() => onDisconnectOpenChange(false)}
        onConfirm={onDisconnect}
      />
    </SettingsGroup>
  );
}
