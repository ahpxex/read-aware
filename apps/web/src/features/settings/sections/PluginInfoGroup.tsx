/**
 * The facts about one installed plugin at the top of its page: version and
 * origin, author, what it may do (each permission spelled out, as at install)
 * and what it runs on a schedule.
 */
import { Caption, DefinitionList } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import {
  contributionText,
  type InstalledPlugin,
  permissionLabelKey,
  permissionNameKey,
  scheduleLabelText,
} from "@/features/plugins";

export function PluginInfoGroup({ plugin }: { plugin: InstalledPlugin }) {
  const { t } = useTranslation("plugins");
  const { manifest } = plugin;
  const permissions = manifest.permissions ?? [];
  const schedules = manifest.schedules ?? [];
  const items = [
    // A plugin listed without a readable manifest has no version to show.
    ...(plugin.manifestUnread
      ? []
      : [
          {
            label: t("settings.info.version"),
            value: [manifest.version, plugin.builtin ? t("settings.builtin") : null].filter(Boolean).join(" · "),
          },
        ]),
    ...(manifest.author ? [{ label: t("settings.info.author"), value: manifest.author }] : []),
    {
      label: t("settings.permissions"),
      value:
        permissions.length === 0 ? (
          t("settings.noPermissions")
        ) : (
          <ul className="flex flex-col gap-1.5">
            {permissions.map((permission) => (
              <li key={permission}>
                <span className="block">{t(permissionNameKey(permission) as never)}</span>
                <Caption className="block text-fg-muted">{t(permissionLabelKey(permission) as never)}</Caption>
              </li>
            ))}
          </ul>
        ),
    },
  ];
  return (
    <div className="flex flex-col gap-3">
      <DefinitionList variant="inline" items={items} />
      {/* Each line already says it is a schedule ("Scheduled: …"). */}
      {schedules.map((schedule) => (
        <Caption key={schedule.id} className="block text-fg-muted">
          {t(schedule.mode === "deferred" ? "settings.deferredScheduleLine" : "settings.scheduleLine", {
            label: contributionText(scheduleLabelText(manifest, schedule)),
            minutes: schedule.everyMinutes,
          })}
        </Caption>
      ))}
    </div>
  );
}
