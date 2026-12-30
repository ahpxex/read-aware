import { DiscordLogo, EnvelopeSimple, Globe, Heart, Star } from "@phosphor-icons/react";
import { Button, buttonClassName, SettingsGroup, SettingsRow, Spinner, Toggle } from "@read-aware/ui";
import { useExternalLink } from "@/hooks/useExternalLink";
import {
  PROJECT_AUTHOR_URL,
  PROJECT_CONTACT_EMAIL,
  PROJECT_DISCORD_URL,
  PROJECT_REPOSITORY_URL,
  siteBaseUrl,
} from "@/platform/site-url";
import { Trans, useTranslation } from "@/i18n";
import { AboutOpening } from "../components/AboutOpening";
import { DiagnosticsReportDialog } from "../components/DiagnosticsReportDialog";
import { ProjectionRepairDialog } from "../components/ProjectionRepairDialog";
import { SettingsPage } from "../components/SettingsPage";
import { useDiagnosticsReport } from "../hooks/useDiagnosticsReport";
import { useGeneralPreferences } from "../hooks/useGeneralSettings";
import { useMaintenanceSurface } from "../hooks/useMaintenanceSurface";
import { useProjectionRepair } from "../hooks/useProjectionRepair";
import { useSettingsNavigation } from "../state/settings-navigation-context";
import { DiagnosticsTools } from "./DiagnosticsTools";
import { UpdateRows } from "./UpdateRows";

/**
 * The section's two pages, and the dialogs either of them opens: the rest of
 * the app can ask for a report or a repair whichever one is on screen. The app
 * never uploads anything on its own; this is the entire reporting surface.
 */
export function AboutPanel() {
  const { t } = useTranslation("settings");
  const { location } = useSettingsNavigation();
  const diagnostics = useDiagnosticsReport();
  const repair = useProjectionRepair();
  return (
    <>
      {location === "about/diagnostics" ? (
        <SettingsPage title={t("about.diagnostics.more")}>
          <DiagnosticsTools diagnostics={diagnostics} repair={repair} />
        </SettingsPage>
      ) : (
        <AboutOverview diagnostics={diagnostics} />
      )}
      <DiagnosticsReportDialog diagnostics={diagnostics} />
      <ProjectionRepairDialog repair={repair} />
    </>
  );
}

function AboutOverview({
  diagnostics: { report, open: openReport },
}: {
  diagnostics: ReturnType<typeof useDiagnosticsReport>;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const openLink = useExternalLink();
  const general = useGeneralPreferences();
  const diagnosticsControlRef = useMaintenanceSurface("diagnostics");
  const { open } = useSettingsNavigation();

  return (
    <SettingsPage title={t("about.title")} opening={<AboutOpening />}>
      <SettingsGroup title={t("about.updates.title")}>
        <UpdateRows general={general} />
      </SettingsGroup>

      <SettingsGroup title={t("about.diagnostics.title")} description={t("about.diagnostics.description")}>
        <SettingsRow
          title={t("about.diagnostics.reportRow.title")}
          control={
            <Button
              ref={diagnosticsControlRef}
              variant="outline"
              size="xs"
              disabled={report !== null}
              onClick={() => openReport("send")}
            >
              {report?.step === "assembling" && report.action === "send" && <Spinner size="sm" />}
              {t("about.diagnostics.reportRow.button")}
            </Button>
          }
        />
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
        <SettingsRow
          title={t("about.diagnostics.more")}
          opens={{ onClick: () => open("about/diagnostics"), "data-settings-page": "about/diagnostics" }}
        />
      </SettingsGroup>

      <footer className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <nav aria-label={t("about.links")} className="flex flex-wrap gap-x-5 gap-y-1 pointer-coarse:gap-y-3">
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
        </nav>
        <p className="font-sans text-caption text-fg-muted">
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
        </p>
      </footer>
    </SettingsPage>
  );
}
