/**
 * The header's update chip: on screen while an update is ready to install,
 * moving, failed to install, or installed and waiting for a restart. A
 * failure says why (its tooltip); when trying again can help the chip checks
 * again, which parks a fresh update to install, and otherwise it leads to
 * Settings → About, where the update, its failure and the check live. An
 * installed update restarts the app into it; a restart the system refused
 * says so and restarts again on the next click, never downloading it again.
 */
import { ArrowCircleDown, ArrowClockwise, WarningCircle } from "@phosphor-icons/react";
import { Button, Tooltip } from "@read-aware/ui";
import { useSetAtom } from "jotai";
import { useTranslation } from "@/i18n";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";
import { useSoftwareUpdate } from "../hooks/useSoftwareUpdate";
import { describeUpdateFailure } from "../lib/update-failure";

export function UpdateIndicator() {
  const { t } = useTranslation("nav");
  const { state, checkForUpdates, installUpdate, restartToFinishUpdate } = useSoftwareUpdate();
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  const setSectionRequest = useSetAtom(settingsSectionRequestAtom);

  const installFailed = state.phase === "error" && state.errorStage === "install";
  const installReady =
    state.phase === "available" || state.phase === "permission-required" || state.phase === "installer-open";
  const restartPending = state.phase === "restart-required";
  const restartFailed = restartPending && state.errorStage === "restart";
  const visible =
    installReady || state.phase === "downloading" || state.phase === "installing" || installFailed || restartPending;

  if (!visible) return null;

  // An install that failed, or a restart into an installed update the system refused.
  const failure = installFailed || restartFailed ? describeUpdateFailure(state.errorCode) : null;

  const label =
    state.phase === "downloading"
      ? state.progress === null
        ? t("update.downloading")
        : t("update.downloadingProgress", { progress: state.progress })
      : state.phase === "installing"
        ? t("update.installing")
        : restartPending
          ? t("update.restartRequired")
          : failure
            ? failure.retryable
              ? t("update.failed")
              : t("update.failedFinal")
            : t("update.available");

  const tooltip =
    failure?.reason ??
    (restartPending && state.availableVersion
      ? t("update.restartRequiredVersion", { version: state.availableVersion })
      : installReady && state.availableVersion
        ? t("update.availableVersion", { version: state.availableVersion })
        : label);

  const busy = state.phase === "downloading" || state.phase === "installing";
  const handleClick = () => {
    if (restartPending) void restartToFinishUpdate();
    else if (failure?.retryable) void checkForUpdates();
    else if (failure) {
      setSectionRequest("general");
      setSettingsOpen(true);
    } else if (installReady) void installUpdate();
  };

  return (
    <Tooltip content={tooltip} side="bottom" align="start">
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={handleClick}
        className="shrink-0 whitespace-nowrap px-2 text-caption text-fg-muted disabled:cursor-default disabled:opacity-75"
      >
        {failure ? (
          <WarningCircle size={15} weight="regular" aria-hidden="true" />
        ) : restartPending ? (
          <ArrowClockwise size={15} weight="regular" aria-hidden="true" />
        ) : (
          <ArrowCircleDown size={15} weight="regular" aria-hidden="true" />
        )}
        <span>{label}</span>
      </Button>
    </Tooltip>
  );
}
