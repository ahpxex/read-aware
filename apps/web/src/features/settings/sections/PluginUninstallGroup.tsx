/** The last group on a plugin's page: reporting it to the marketplace's keepers and uninstalling it. */
import { Button, SettingsGroup, SettingsRow } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import {
  type InstalledPlugin,
  PluginReportDialog,
  pluginDisplayName,
  pluginNameText,
  usePluginReport,
} from "@/features/plugins";
import { PluginUninstallDialog } from "../components/PluginUninstallDialog";
import { usePluginUninstall } from "../hooks/usePluginUninstall";

export function PluginUninstallGroup({ plugin }: { plugin: InstalledPlugin }) {
  const { t } = useTranslation("plugins");
  const uninstall = usePluginUninstall();
  const report = usePluginReport();
  const { manifest } = plugin;
  return (
    <SettingsGroup title={t("settings.uninstallGroup.title")}>
      <SettingsRow
        title={t("settings.uninstallGroup.row")}
        description={t(
          manifest.syncedCollections?.length ? "settings.uninstallDialog.bodySynced" : "settings.uninstallDialog.body",
        )}
        control={
          <Button variant="danger-outline" size="xs" disabled={uninstall.busy} onClick={() => uninstall.ask(plugin)}>
            {t("settings.uninstall")}
          </Button>
        }
      />
      <SettingsRow
        title={t("report.row")}
        description={t("report.rowDescription")}
        control={
          <Button
            variant="outline"
            size="xs"
            onClick={() => report.ask({ id: manifest.id, name: pluginNameText(manifest), version: manifest.version })}
          >
            {t("report.action")}
          </Button>
        }
      />
      <PluginReportDialog
        open={report.open}
        pluginName={pluginDisplayName(manifest)}
        sending={report.sending}
        failed={report.failed}
        onClose={report.cancel}
        onSend={(draft) => void report.send(draft)}
      />
      <PluginUninstallDialog
        open={uninstall.open}
        pluginName={uninstall.pluginName}
        busy={uninstall.busy}
        synced={uninstall.synced}
        removeSynced={uninstall.removeSynced}
        onRemoveSyncedChange={uninstall.setRemoveSynced}
        onClose={uninstall.cancel}
        onConfirm={() => void uninstall.confirm()}
      />
    </SettingsGroup>
  );
}
