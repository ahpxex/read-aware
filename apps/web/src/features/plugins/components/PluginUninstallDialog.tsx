import { Button, Dialog, Spinner } from "@read-aware/ui";
import { useTranslation } from "../../../i18n";

type PluginUninstallDialogProps = {
  /** The plugin awaiting confirmation; `null` keeps the dialog closed. */
  pluginName: string | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
};

/**
 * Uninstall confirmation for the Plugins row's trash button — the same
 * icon-then-dialog shape as removing a book or an imported font. The copy
 * names what goes (files, private documents) and what stays (settings).
 */
export function PluginUninstallDialog({ pluginName, busy, onClose, onConfirm }: PluginUninstallDialogProps) {
  const { t } = useTranslation("plugins");
  return (
    <Dialog
      open={pluginName !== null}
      onClose={onClose}
      title={t("settings.uninstallDialog.title", { name: pluginName ?? "" })}
      className="w-full max-w-md"
    >
      <div className="space-y-4">
        <p className="font-sans text-sm leading-6 text-fg-muted">{t("settings.uninstallDialog.body")}</p>
        <div className="flex justify-end gap-2">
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
