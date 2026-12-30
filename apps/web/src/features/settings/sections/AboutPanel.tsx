import { useEffect, useState } from "react";
import { DiscordLogo, EnvelopeSimple, Globe, Heart, Star } from "@phosphor-icons/react";
import { buttonClassName, ChristmasTree, SettingsRow, Snowfall, Toggle } from "@read-aware/ui";
import { useExternalLink } from "@/hooks/useExternalLink";
import { isAndroid, isIOS, isTauri } from "@/platform/environment";
import {
  PROJECT_AUTHOR_URL,
  PROJECT_CONTACT_EMAIL,
  PROJECT_DISCORD_URL,
  PROJECT_REPOSITORY_URL,
  siteBaseUrl,
} from "@/platform/site-url";
import { Trans, useTranslation } from "@/i18n";
import { useSoftwareUpdate, versionCodename, versionOccasion } from "@/features/update";
import { SettingsGroup } from "../components/SettingsGroup";
import { SettingsPage } from "../components/SettingsPage";
import { DiagnosticsGroup } from "./DiagnosticsGroup";
import { UpdateRows } from "./UpdateRows";
import { useGeneralPreferences } from "../hooks/useGeneralSettings";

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
  const general = useGeneralPreferences();
  const { loadCurrentVersion } = update;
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

  const christmas = versionOccasion(update.state.currentVersion ?? "") === "christmas";
  const [snowfalls, setSnowfalls] = useState(0);

  return (
    <SettingsPage title={t("about.title")}>
      <SettingsGroup>
        <SettingsRow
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
        <UpdateRows general={general} />
      </SettingsGroup>

      <DiagnosticsGroup
        crashPrompt={
          <SettingsRow
            title={t("general.crashPrompt.title")}
            hint={t("general.crashPrompt.description")}
            control={
              <Toggle
                aria-label={t("general.crashPrompt.title")}
                checked={general.settings.crashPrompt}
                disabled={general.busy}
                onChange={(crashPrompt) => void general.update("crashPrompt", crashPrompt)}
              />
            }
          />
        }
      />

      <SettingsGroup title={t("about.links")}>
        <div className="flex flex-wrap gap-x-6 gap-y-1 pointer-coarse:gap-y-3">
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
              className={buttonClassName({ variant: "link", size: "sm" })}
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
