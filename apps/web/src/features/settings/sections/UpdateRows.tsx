import { useSyncExternalStore } from "react";
import { ChoiceGroup, SettingsRow, Toggle } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { unavailableMaintenanceSurface } from "@/platform/maintenance-surfaces";
import { getUpdateChannel, setUpdateChannel, subscribeUpdateChannel } from "@/platform/update-channel";
import type { useGeneralPreferences } from "../hooks/useGeneralSettings";

/**
 * The rows of Settings → About on what the app does about updates by itself.
 * Where a store updates the app (iOS), only what it says after an update is
 * left to choose.
 */
export function UpdateRows({
  general,
}: {
  general: Pick<ReturnType<typeof useGeneralPreferences>, "settings" | "busy" | "update">;
}) {
  const { t } = useTranslation("settings");
  const channel = useSyncExternalStore(subscribeUpdateChannel, getUpdateChannel);

  return (
    <>
      {unavailableMaintenanceSurface("updates") === null && (
        <>
          <SettingsRow
            title={t("general.desktopIntegration.autoUpdate.title")}
            control={
              <Toggle
                aria-label={t("general.desktopIntegration.autoUpdate.title")}
                checked={general.settings.autoUpdate}
                disabled={general.busy}
                onChange={(autoUpdate) => void general.update("autoUpdate", autoUpdate)}
              />
            }
          />
          <ChoiceGroup
            layout="row"
            label={t("about.channel.title")}
            hint={t("about.channel.description")}
            value={channel}
            options={[
              { value: "stable", label: t("about.channel.stable") },
              { value: "beta", label: t("about.channel.beta") },
            ]}
            onChange={setUpdateChannel}
          />
        </>
      )}
      <SettingsRow
        title={t("general.desktopIntegration.whatsNewDialog.title")}
        control={
          <Toggle
            aria-label={t("general.desktopIntegration.whatsNewDialog.title")}
            checked={general.settings.whatsNewDialog}
            disabled={general.busy}
            onChange={(whatsNewDialog) => void general.update("whatsNewDialog", whatsNewDialog)}
          />
        }
      />
    </>
  );
}
