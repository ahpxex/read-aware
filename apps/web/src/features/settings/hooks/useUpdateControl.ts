import { describeUpdateFailure, useSoftwareUpdate } from "@/features/update";
import { useTranslation } from "@/i18n";
import { unavailableMaintenanceSurface } from "@/platform/maintenance-surfaces";

/**
 * What Settings → About says about a newer version, and the one thing to press
 * for it: look, install, or restart into it. Null where a store updates the app.
 */
export function useUpdateControl() {
  const { t } = useTranslation("settings");
  const update = useSoftwareUpdate();
  if (unavailableMaintenanceSurface("updates") !== null) return null;

  const { phase, availableVersion, progress, errorStage, errorCode } = update.state;
  const busy = phase === "checking" || phase === "downloading" || phase === "installing";
  const available = phase === "available" || phase === "permission-required" || phase === "installer-open";
  // Installed and waiting for a restart; a refused restart says why and keeps the update installed.
  const restartPending = phase === "restart-required";

  const status = (() => {
    switch (phase) {
      case "restart-required":
        return (
          (errorStage === "restart" ? describeUpdateFailure(errorCode).reason : null) ??
          (availableVersion ? t("about.updateStatus.restartRequired", { version: availableVersion }) : null)
        );
      case "up-to-date":
        return t("about.updateStatus.upToDate");
      case "available":
        return availableVersion ? t("about.updateStatus.available", { version: availableVersion }) : null;
      case "downloading":
        return progress === null
          ? t("about.updateStatus.downloading")
          : t("about.updateStatus.downloadingProgress", { progress });
      case "installing":
        return t("about.updateStatus.installing");
      case "permission-required":
        return t("about.updateStatus.permissionRequired");
      case "installer-open":
        return t("about.updateStatus.installerOpen");
      case "error":
        return describeUpdateFailure(errorCode).reason ?? t("about.updateStatus.failed");
      default:
        return null;
    }
  })();

  return {
    status,
    busy,
    disabled: !update.supported || busy,
    label: restartPending
      ? t("about.restartNow")
      : available
        ? t("about.installUpdate")
        : phase === "checking"
          ? t("about.checkingUpdates")
          : t("about.checkUpdates"),
    press: () => {
      if (restartPending) void update.restartToFinishUpdate();
      else if (available) void update.installUpdate();
      else void update.checkForUpdates();
    },
  };
}
