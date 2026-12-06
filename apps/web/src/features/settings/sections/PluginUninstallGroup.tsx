/** The last group on a plugin's page: uninstalling it, confirmed in a dialog. */
import { Button } from "@read-aware/ui";
import { useTranslation } from "../../../i18n";
import type { InstalledPlugin } from "../../plugins";
import { PluginUninstallDialog } from "../components/PluginUninstallDialog";
import { SettingsGroup } from "../components/SettingsGroup";
import { SettingsRow } from "../components/SettingsRow";
import { usePluginUninstall } from "../hooks/usePluginUninstall";

export function PluginUninstallGroup({ plugin }: { plugin: InstalledPlugin }) {
  const { t } = useTranslation("plugins");
  const uninstall = usePluginUninstall();
  return (
    <SettingsGroup title={t("settings.uninstallGroup.title")}>
      <SettingsRow
        borderless
        title={t("settings.uninstallGroup.row")}
        description={t("settings.uninstallDialog.body")}
        control={
          <Button variant="danger" size="sm" disabled={uninstall.busy} onClick={() => uninstall.ask(plugin)}>
            {t("settings.uninstall")}
          </Button>
        }
      />
      <PluginUninstallDialog
        open={uninstall.open}
        pluginName={uninstall.pluginName}
        busy={uninstall.busy}
        onClose={uninstall.cancel}
        onConfirm={() => void uninstall.confirm()}
      />
    </SettingsGroup>
  );
}
