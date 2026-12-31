/**
 * The folders the reader handed to a plugin, on its page: which they are,
 * where, whether each can be reached now, and taking one back. A plugin asks
 * for them itself, so without any there is nothing to show here.
 */
import { Button, InlineError, Plate, SettingsGroup, SettingsRow } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { InstalledPlugin } from "@/features/plugins";
import { type PluginFoldersAccess, usePluginFolders } from "../hooks/usePluginFolders";

type PluginFoldersGroupProps = {
  plugin: InstalledPlugin;
  /** Injected by stories and tests; this device's folders by default. */
  access?: PluginFoldersAccess;
};

export function PluginFoldersGroup({ plugin, access }: PluginFoldersGroupProps) {
  const { t } = useTranslation("plugins");
  const { folders, failed, busy, takeBack } = usePluginFolders(plugin.manifest.id, access);
  if (!failed && folders.length === 0) return null;
  return (
    <SettingsGroup title={t("settings.folders.title")} hint={t("settings.folders.description")}>
      {failed ? (
        <Plate.Block>
          <InlineError compact>{t("settings.folders.loadFailed")}</InlineError>
        </Plate.Block>
      ) : (
        folders.map((folder) => (
          <SettingsRow
            key={folder.id}
            title={folder.name}
            description={
              (folder.path || folder.state !== "available") && (
                <>
                  {folder.path && <span className="block break-all">{folder.path}</span>}
                  {folder.state !== "available" && (
                    <span className="block text-danger">{t(`settings.folders.${folder.state}`)}</span>
                  )}
                </>
              )
            }
            control={
              <Button
                variant="outline"
                size="xs"
                aria-label={t("settings.folders.takeBackLabel", { name: folder.name })}
                disabled={busy}
                onClick={() => void takeBack(folder)}
              >
                {t("settings.folders.takeBack")}
              </Button>
            }
          />
        ))
      )}
    </SettingsGroup>
  );
}
