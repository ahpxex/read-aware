import { useEffect, useState, useSyncExternalStore } from "react";
import { DiscordLogo, EnvelopeSimple, Globe, Heart, Star } from "@phosphor-icons/react";
import { Button, buttonClassName, ChoiceGroup, ChristmasTree, SettingsRow, Snowfall, Spinner } from "@read-aware/ui";
import { useExternalLink } from "@/hooks/useExternalLink";
import { isAndroid, isIOS, isTauri } from "@/platform/environment";
import { unavailableMaintenanceSurface } from "@/platform/maintenance-surfaces";
import {
  PROJECT_AUTHOR_URL,
  PROJECT_CONTACT_EMAIL,
  PROJECT_DISCORD_URL,
  PROJECT_REPOSITORY_URL,
  siteBaseUrl,
} from "@/platform/site-url";
import { Trans, useTranslation } from "@/i18n";
import { getUpdateChannel, setUpdateChannel, subscribeUpdateChannel } from "@/platform/update-channel";
import { describeUpdateFailure, useSoftwareUpdate, versionCodename, versionOccasion } from "@/features/update";
import { SettingsGroup } from "../components/SettingsGroup";
import { SettingsPage } from "../components/SettingsPage";
import { DiagnosticsGroup } from "./DiagnosticsGroup";
import { useMaintenanceSurface } from "../hooks/useMaintenanceSurface";

function valueText(text: string) {
  return <span className="font-sans text-sm text-fg-muted">{text}</span>;
}

/** `0.4.1 「El Alto」` — the minor series' codename rides along when it has one. */
function formatVersion(version: string | null, unknownLabel: string): string {
  if (!version) return unknownLabel;
  const codename = versionCodename(version);
  return codename ? `${version} 「${codename}」` : version;
}

export function AboutPanel() {
  const { t } = useTranslation(["settings", "common", "nav"]);
  const openLink = useExternalLink();
  const update = useSoftwareUpdate();
  const { loadCurrentVersion } = update;
  const updateControlRef = useMaintenanceSurface("updates");
  const channel = useSyncExternalStore(subscribeUpdateChannel, getUpdateChannel);
  const buildLabel = !isTauri()
    ? t("about.buildWeb")
    : isAndroid()
      ? t("about.buildAndroid")
      : isIOS()
        ? t("about.buildIos")
        : t("about.buildDesktop");

  const showUpdates = unavailableMaintenanceSurface("updates") === null;

  useEffect(() => {
    void loadCurrentVersion();
  }, [loadCurrentVersion]);

  const christmas = versionOccasion(update.state.currentVersion ?? "") === "christmas";
  const [snowfalls, setSnowfalls] = useState(0);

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
    <SettingsPage title={t("about.title")} description={t("about.description")}>
      <SettingsGroup title="ReadAware">
        <SettingsRow
          borderless
          title={t("about.version")}
          control={
            <span className="flex items-center gap-1">
              {valueText(`${formatVersion(update.state.currentVersion, t("about.versionUnknown"))} · ${buildLabel}`)}
              {christmas && (
                <ChristmasTree
                  label={t("nav:update.letItSnow")}
                  onPress={() => setSnowfalls((count) => count + 1)}
                  className="-my-1"
                />
              )}
              <Snowfall falls={snowfalls} className="fixed" />
            </span>
          }
        />
        {showUpdates && (
          <>
            <SettingsRow
              title={t("about.updates.title")}
              description={t("about.updates.description")}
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
              title={t("about.channel.title")}
              description={t("about.channel.description")}
              control={
                <ChoiceGroup
                  value={channel}
                  options={[
                    { value: "stable", label: t("about.channel.stable") },
                    { value: "beta", label: t("about.channel.beta") },
                  ]}
                  onChange={(next) => {
                    setUpdateChannel(next);
                  }}
                />
              }
            />
          </>
        )}
      </SettingsGroup>

      <DiagnosticsGroup />

      <SettingsGroup title={t("about.links")}>
        <div className="flex flex-wrap gap-2 pointer-coarse:gap-y-3">
          {[
            { href: PROJECT_REPOSITORY_URL, icon: Star, label: t("common:community.star") },
            { href: PROJECT_DISCORD_URL, icon: DiscordLogo, label: t("common:community.discord") },
            { href: siteBaseUrl(), icon: Globe, label: t("about.website.title") },
            { href: `mailto:${PROJECT_CONTACT_EMAIL}`, icon: EnvelopeSimple, label: t("about.contact.title") },
          ].map(({ href, icon: Icon, label }) => (
            <a
              key={href}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={openLink}
              className={buttonClassName({ variant: "outline", size: "sm" })}
            >
              <Icon size={16} aria-hidden="true" />
              {label}
            </a>
          ))}
        </div>
      </SettingsGroup>
      <footer className="pt-2 text-center font-sans text-caption text-fg-muted">
        <Trans
          ns="common"
          i18nKey="community.madeBy"
          components={{
            heart: (
              <Heart
                size={12}
                weight="fill"
                role="img"
                aria-label={t("common:community.love")}
                className="mx-0.5 inline-block align-[-2px]"
              />
            ),
            author: (
              <a
                href={PROJECT_AUTHOR_URL}
                target="_blank"
                rel="noopener noreferrer"
                onClick={openLink}
                className="underline-offset-4 hover:text-fg hover:underline"
              />
            ),
          }}
        />
      </footer>
    </SettingsPage>
  );
}
