/** The confirmation before this device stops syncing: signing out of the account, or leaving a transport. */
import { Button, Dialog } from "@read-aware/ui";
import { useTranslation } from "@/i18n";

type SyncDisconnectDialogProps = {
  /** An account signs out on this device; a plugin transport disconnects. */
  kind?: "account" | "transport";
  open: boolean;
  /** Locks the confirmation while a connection operation is running. */
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
};

export function SyncDisconnectDialog({
  kind = "transport",
  open,
  busy,
  onClose,
  onConfirm,
}: SyncDisconnectDialogProps) {
  const { t } = useTranslation("settings");
  const account = kind === "account";
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={account ? t("dataSync.accountPage.signOut.title") : t("dataSync.connected.disconnectTitle")}
    >
      <div className="space-y-4">
        <p>{account ? t("dataSync.accountPage.signOut.body") : t("dataSync.connected.disconnectBody")}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
            {t("dataSync.connected.cancel")}
          </Button>
          {/* Signing out keeps everything on this device: not a destructive act. */}
          <Button variant={account ? "solid" : "danger"} size="sm" disabled={busy} onClick={onConfirm}>
            {account ? t("dataSync.accountPage.signOut.confirm") : t("dataSync.connected.disconnect")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
