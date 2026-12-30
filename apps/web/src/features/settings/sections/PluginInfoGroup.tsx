/**
 * The facts about one installed plugin, after everything that can be set: version and
 * origin, author, what it may do (each permission as the sentence shown at install)
 * and what it runs on a schedule.
 */
import type { ReactNode } from "react";
import { SettingsGroup, SettingsRow } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { contributionText, type InstalledPlugin, permissionLabelKey, scheduleLabelText } from "@/features/plugins";

const fact = (text: ReactNode) => <span className="font-sans text-label text-fg-muted">{text}</span>;

export function PluginInfoGroup({ plugin }: { plugin: InstalledPlugin }) {
  const { t } = useTranslation("plugins");
  const { manifest } = plugin;
  const permissions = manifest.permissions ?? [];
  const schedules = manifest.schedules ?? [];
  return (
    <SettingsGroup title={t("settings.info.title")}>
      {/* A plugin listed without a readable manifest has no version to show. */}
      {!plugin.manifestUnread && (
        <SettingsRow
          title={t("settings.info.version")}
          control={fact([manifest.version, plugin.builtin ? t("settings.builtin") : null].filter(Boolean).join(" · "))}
        />
      )}
      {manifest.author && <SettingsRow title={t("settings.info.author")} control={fact(manifest.author)} />}
      <SettingsRow
        title={t("settings.permissions")}
        control={permissions.length === 0 ? fact(t("settings.noPermissions")) : undefined}
        detail={
          permissions.length + schedules.length > 0 ? (
            <ul className="flex flex-col gap-1 text-pretty font-sans text-caption text-fg-subtle pointer-coarse:text-label">
              {permissions.map((permission) => (
                <li key={permission}>{t(permissionLabelKey(permission) as never)}</li>
              ))}
              {/* When it runs by itself. */}
              {schedules.map((schedule) => (
                <li key={schedule.id}>
                  {t(schedule.mode === "deferred" ? "settings.deferredScheduleLine" : "settings.scheduleLine", {
                    label: contributionText(scheduleLabelText(manifest, schedule)),
                    minutes: schedule.everyMinutes,
                  })}
                </li>
              ))}
            </ul>
          ) : undefined
        }
      />
    </SettingsGroup>
  );
}
