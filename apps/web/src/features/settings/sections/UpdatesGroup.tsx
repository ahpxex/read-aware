import { useEffect, useSyncExternalStore } from "react";
import { Button, ChoiceGroup, SettingsRow, Spinner, Toggle } from "@read-aware/ui";
import { describeUpdateFailure, useSoftwareUpdate } from "@/features/update";
import { useTranslation } from "@/i18n";
import { unavailableMaintenanceSurface } from "@/platform/maintenance-surfaces";
import { getUpdateChannel, setUpdateChannel, subscribeUpdateChannel } from "@/platform/update-channel";
import { SettingsGroup } from "../components/SettingsGroup";
import type { useGeneralPreferences } from "../hooks/useGeneralSettings";
import { useMaintenanceSurface } from "../hooks/useMaintenanceSurface";

/**
 * The app's updates: which version runs, whether there is a newer one, and
 * what the app does about it by itself. Where a store updates the app (iOS),
 * only what it says after an update is left to choose.
 */
export function UpdatesGroup({
  general,
}: {
  general: Pick<ReturnType<typeof useGeneralPreferences>, "settings" | "busy" | "update">;
}) {
  const { t } = useTranslation("settings");
  const update = useSoftwareUpdate();
  const { loadCurrentVersion } = update;
  const updateControlRef = useMaintenanceSurface("updates");
  const channel = useSyncExternalStore(subscribeUpdateChannel, getUpdateChannel);
  const showUpdates = unavailableMaintenanceSurface("updates") === null;

  useEffect(() => {
    void loadCurrentVersion();
  }, [loadCurrentVersion]);

  const busy =
    update.state.phase === "checking" || update.state.phase === "downloading" || update.state.phase === "installing";
  const updateAvailable =
    update.state.phase === "available" ||
    update.state.phase === "permission-required" ||
    update.state.phase === "installer-open";
  // Installed and waiting for a restart; a refused restart says why and keeps the update installed.
  const restartPending = update.state.phase === "restart-required";
  const restartFailure =
    restartPending && update.state.errorStage === "restart"
      ? describeUpdateFailure(update.state.errorCode).reason
      : null;
  const status = restartPending
    ? (restartFailure ??
      (update.state.availableVersion
        ? t("about.updateStatus.restartRequired", { version: update.state.availableVersion })
        : null))
    : update.state.phase === "up-to-date"
      ? t("about.updateStatus.upToDate")
      : update.state.phase === "available" && update.state.availableVersion
        ? t("about.updateStatus.available", { version: update.state.availableVersion })
        : update.state.phase === "downloading"
          ? update.state.progress === null
            ? t("about.updateStatus.downloading")
            : t("about.updateStatus.downloadingProgress", { progress: update.state.progress })
          : update.state.phase === "installing"
            ? t("about.updateStatus.installing")
            : update.state.phase === "permission-required"
              ? t("about.updateStatus.permissionRequired")
              : update.state.phase === "installer-open"
                ? t("about.updateStatus.installerOpen")
                : update.state.phase === "error"
                  ? (describeUpdateFailure(update.state.errorCode).reason ?? t("about.updateStatus.failed"))
                  : null;

  return (
    <SettingsGroup title={showUpdates ? t("about.updates.title") : undefined}>
      {showUpdates && (
        <>
          <SettingsRow
            title={update.state.currentVersion ? `ReadAware ${update.state.currentVersion}` : t("about.version")}
            control={
              <span className="flex items-center gap-2">
                {status && (
                  <span className="line-clamp-3 max-w-64 text-right text-caption text-fg-muted">{status}</span>
                )}
                <Button
                  ref={updateControlRef}
                  variant="outline"
                  size="sm"
                  disabled={!update.supported || busy}
                  onClick={() => {
                    if (restartPending) void update.restartToFinishUpdate();
                    else if (updateAvailable) void update.installUpdate();
                    else void update.checkForUpdates();
                  }}
                >
                  {busy && <Spinner size="sm" />}
                  {restartPending
                    ? t("about.restartNow")
                    : updateAvailable
                      ? t("about.installUpdate")
                      : update.state.phase === "checking"
                        ? t("about.checkingUpdates")
                        : t("about.checkUpdates")}
                </Button>
              </span>
            }
          />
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
    </SettingsGroup>
  );
}
