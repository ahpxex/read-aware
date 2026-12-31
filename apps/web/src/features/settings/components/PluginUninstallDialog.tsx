import { Button, Checkbox, Dialog, Spinner } from "@read-aware/ui";
import { useTranslation } from "@/i18n";

type PluginUninstallDialogProps = {
  open: boolean;
  pluginName: string;
  busy: boolean;
  /** Whether the plugin keeps documents that sync, which uninstalling leaves. */
  synced: boolean;
  /** Remove those as well, here and on the reader's other devices. */
  removeSynced: boolean;
  onRemoveSyncedChange: (remove: boolean) => void;
  onClose: () => void;
  onConfirm: () => void;
};

/**
 * Uninstall confirmation for the Plugins row's trash button — the same
 * icon-then-dialog shape as removing a book or an imported font. The copy
 * names what goes (files, private documents) and what stays (settings, and
 * documents that sync, unless the reader ticks them away).
 */
export function PluginUninstallDialog({
  open,
  pluginName,
  busy,
  synced,
  removeSynced,
  onRemoveSyncedChange,
  onClose,
  onConfirm,
}: PluginUninstallDialogProps) {
  const { t } = useTranslation("plugins");
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("settings.uninstallDialog.title", { name: pluginName })}
      className="w-full max-w-md"
    >
      <div className="space-y-4">
        <p className="font-sans text-sm leading-6 text-fg-muted">
          {t(synced ? "settings.uninstallDialog.bodySynced" : "settings.uninstallDialog.body")}
        </p>
        {synced ? (
          <Checkbox
            label={t("settings.uninstallDialog.removeSynced")}
            checked={removeSynced}
            disabled={busy}
            onChange={(event) => onRemoveSyncedChange(event.currentTarget.checked)}
          />
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
            {t("settings.uninstallDialog.cancel")}
          </Button>
          <Button variant="danger" size="sm" onClick={onConfirm} disabled={busy} aria-busy={busy}>
            {busy ? <Spinner size="sm" className="mr-1.5" /> : null}
            {t("settings.uninstall")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
