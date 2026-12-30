/**
 * What one installed plugin may do, after everything that can be set: each
 * permission as the sentence shown at install, what it runs on a schedule, and,
 * where the host limits them, the books all of that applies to.
 */
import { Caption, Plate, SettingsGroup } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import {
  contributionText,
  type InstalledPlugin,
  permissionLabelKey,
  type PluginBookOption,
  scheduleLabelText,
} from "@/features/plugins";
import { showsPluginBookAccess } from "@/domain/plugin-book-access-offer";
import { PluginBookAccessRows } from "./PluginBookAccessRows";

type PluginPermissionsGroupProps = {
  plugin: InstalledPlugin;
  books: readonly PluginBookOption[];
};

export function PluginPermissionsGroup({ plugin, books }: PluginPermissionsGroupProps) {
  const { t } = useTranslation("plugins");
  const { manifest } = plugin;
  const permissions = manifest.permissions ?? [];
  const schedules = manifest.schedules ?? [];
  return (
    <SettingsGroup title={t("settings.permissions")}>
      <Plate.Block>
        {permissions.length + schedules.length > 0 ? (
          <ul className="flex flex-col gap-1.5 text-pretty font-sans text-label text-fg-muted pointer-coarse:text-sm">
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
        ) : (
          <Caption className="text-fg-muted">{t("settings.noPermissions")}</Caption>
        )}
      </Plate.Block>
      {showsPluginBookAccess(plugin) && <PluginBookAccessRows key={manifest.id} plugin={plugin} books={books} />}
    </SettingsGroup>
  );
}
