import { useEffect, useState } from "react";
import { Button, ChristmasTree, Snowfall, Spinner } from "@read-aware/ui";
import { isAndroid, isIOS, isTauri } from "@/platform/environment";
import { useTranslation } from "@/i18n";
import { useSoftwareUpdate, versionCodename, versionOccasion } from "@/features/update";
import appIcon from "../../../../../desktop/src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset/AppIcon-60x60@3x.png";
import { useMaintenanceSurface } from "../hooks/useMaintenanceSurface";
import { useUpdateControl } from "../hooks/useUpdateControl";
import { SettingsOpening } from "./SettingsOpening";

/** `0.4.1 「El Alto」` — the minor series' codename rides along when it has one. */
function formatVersion(version: string | null, unknownLabel: string): string {
  if (!version) return unknownLabel;
  const codename = versionCodename(version);
  return codename ? `${version} 「${codename}」` : version;
}

/** The app itself: its icon, the version that runs, and whether there is a newer one. */
export function AboutOpening() {
  const { t } = useTranslation(["settings", "nav"]);
  const { state, loadCurrentVersion } = useSoftwareUpdate();
  const update = useUpdateControl();
  const updateControlRef = useMaintenanceSurface("updates");
  const [snowfalls, setSnowfalls] = useState(0);
  const buildLabel = !isTauri()
    ? t("about.buildWeb")
    : isAndroid()
      ? t("about.buildAndroid")
      : isIOS()
        ? t("about.buildIos")
        : t("about.buildDesktop");

  useEffect(() => {
    void loadCurrentVersion();
  }, [loadCurrentVersion]);

  return (
    <SettingsOpening
      // The full square, without the margin a desktop's icon has: its corners and its line are the app's own.
      leading={
        <img
          src={appIcon}
          alt=""
          width={52}
          height={52}
          className="size-13 shrink-0 rounded-surface border border-border-strong"
        />
      }
      says="ReadAware"
      means={
        <>
          <span className="inline-flex items-center gap-1">
            <span>{`${formatVersion(state.currentVersion, t("about.versionUnknown"))} · ${buildLabel}`}</span>
            {versionOccasion(state.currentVersion ?? "") === "christmas" && (
              <ChristmasTree
                label={t("nav:update.letItSnow")}
                onPress={() => setSnowfalls((count) => count + 1)}
                className="-my-1"
              />
            )}
            <Snowfall falls={snowfalls} className="fixed" />
          </span>
          {update?.status && (
            <span role="status" className="block">
              {update.status}
            </span>
          )}
        </>
      }
      control={
        update && (
          <Button ref={updateControlRef} variant="outline" size="sm" disabled={update.disabled} onClick={update.press}>
            {update.busy && <Spinner size="sm" />}
            {update.label}
          </Button>
        )
      }
    />
  );
}
