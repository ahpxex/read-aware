import { InlineError, PictureChoice, Select, SettingsRow, Spinner, Toggle } from "@read-aware/ui";
import { describeError } from "@/i18n/describe-error";
import { useGeneralSettings } from "../hooks/useGeneralSettings";
import { isLinux, isMacOS, isMobileOS, isWindows } from "@/platform/environment";
import { LOCALES, LOCALE_LABELS, useLocale, useTranslation } from "@/i18n";
import { SettingsGroup } from "../components/SettingsGroup";
import { SettingsPage } from "../components/SettingsPage";
import { StartViewPicture } from "../components/StartViewPicture";
import type { StartView } from "../lib/general-settings";
import { CommandLineToolRow } from "./CommandLineToolRow";
import { UpdatesGroup } from "./UpdatesGroup";

const START_VIEW_VALUES: StartView[] = ["shelf", "resume"];

const LANGUAGE_OPTIONS = LOCALES.map((locale) => ({
  value: locale,
  label: LOCALE_LABELS[locale],
}));

export function GeneralPanel() {
  const { t } = useTranslation(["settings", "common"]);
  const { settings, startup, busy, update, retry } = useGeneralSettings();
  const failure = startup.status === "failed" ? describeError(startup.error) : null;
  const activeLocale = useLocale();
  const mobile = isMobileOS();

  const startViewOptions = START_VIEW_VALUES.map((value) => ({
    value,
    label: t(`general.startViewOptions.${value}`),
    picture: <StartViewPicture view={value} />,
  }));

  return (
    <SettingsPage title={t("general.title")}>
      <SettingsGroup>
        <PictureChoice
          className="pb-3"
          label={t("general.startView")}
          value={settings.startView}
          options={startViewOptions}
          disabled={busy}
          onChange={(startView) => void update("startView", startView)}
        />
        <SettingsRow
          title={t("general.language")}
          control={
            <Select
              ariaLabel={t("general.language")}
              variant="row"
              value={settings.language ?? activeLocale}
              disabled={busy}
              onChange={(language) => void update("language", language as (typeof LOCALES)[number])}
              options={LANGUAGE_OPTIONS}
            />
          }
        />
      </SettingsGroup>

      <UpdatesGroup general={{ settings, busy, update }} />

      {/* A phone has no desktop to integrate with. */}
      {!mobile && (
        <SettingsGroup title={t("general.desktopIntegration.title")}>
          {/* The browser shell has no startup registration at all. */}
          {startup.status !== "unsupported" && (
            <SettingsRow
              title={t("general.desktopIntegration.launchAtStartup.title")}
              description={
                failure ? (
                  <InlineError
                    compact
                    onRetry={failure.retryable && !busy ? retry : undefined}
                    retryLabel={t("common:errorBoundary.retry")}
                  >
                    {failure.body}
                  </InlineError>
                ) : undefined
              }
              control={
                startup.status === "loading" ? (
                  <Spinner size="sm" />
                ) : (
                  <Toggle
                    aria-label={t("general.desktopIntegration.launchAtStartup.title")}
                    checked={startup.status === "ready" && startup.enabled}
                    disabled={busy || startup.status !== "ready"}
                    aria-busy={busy}
                    onChange={(launchAtStartup) => void update("launchAtStartup", launchAtStartup)}
                  />
                )
              }
            />
          )}
          {startup.status !== "unsupported" && (
            <SettingsRow
              title={t("general.desktopIntegration.keepRunningInBackground.title")}
              hint={
                isMacOS()
                  ? t("general.desktopIntegration.keepRunningInBackground.descriptionMac")
                  : t("general.desktopIntegration.keepRunningInBackground.description")
              }
              control={
                <Toggle
                  aria-label={t("general.desktopIntegration.keepRunningInBackground.title")}
                  checked={settings.keepRunningInBackground}
                  disabled={busy}
                  onChange={(keepRunningInBackground) =>
                    void update("keepRunningInBackground", keepRunningInBackground)
                  }
                />
              }
            />
          )}
          <SettingsRow
            title={t("general.desktopIntegration.fileAssociations.title")}
            hint={
              isMacOS()
                ? t("general.desktopIntegration.fileAssociations.descriptionMac")
                : isWindows() || isLinux()
                  ? t("general.desktopIntegration.fileAssociations.descriptionRegistration")
                  : t("general.desktopIntegration.fileAssociations.description")
            }
            control={
              <Toggle
                aria-label={t("general.desktopIntegration.fileAssociations.title")}
                checked={settings.fileAssociations}
                disabled={busy}
                onChange={(fileAssociations) => void update("fileAssociations", fileAssociations)}
              />
            }
          />
          <CommandLineToolRow />
        </SettingsGroup>
      )}
    </SettingsPage>
  );
}
