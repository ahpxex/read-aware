import { SettingsRow, TimeField, Toggle } from "@read-aware/ui";
import { useTranslation } from "../../../i18n";
import { SettingsGroup } from "../../settings";
import type { ReadingNotificationSwitch, useReadingNotifications } from "../hooks/useReadingNotifications";

type ReadingNotifications = ReturnType<typeof useReadingNotifications>;

/** Settings → Reminders → Reading notifications: what this device sends and when. */
export function ReadingNotificationsGroup({ reading }: { reading: ReadingNotifications }) {
  const { t } = useTranslation("settings");

  const toggle = (name: ReadingNotificationSwitch, checked: boolean, title: string) => (
    <Toggle
      aria-label={title}
      checked={checked}
      disabled={reading.busy}
      aria-busy={reading.busy}
      onChange={(value) => void reading.set(name, value)}
    />
  );

  const kinds = [
    ["readingDailySummary", reading.daily, "daily"],
    ["readingWeeklyReview", reading.weekly, "weekly"],
    ["readingIdleNudge", reading.idle, "idle"],
  ] as const;

  return (
    <SettingsGroup title={t("reminders.reading.title")} description={t("reminders.reading.description")}>
      <SettingsRow
        borderless
        title={t("reminders.reading.enabled.title")}
        description={t("reminders.reading.enabled.description")}
        control={toggle("readingNotifications", reading.enabled, t("reminders.reading.enabled.title"))}
      />
      {reading.enabled && (
        <>
          {kinds.map(([name, checked, key]) => (
            <SettingsRow
              key={name}
              title={t(`reminders.reading.${key}.title`)}
              description={t(`reminders.reading.${key}.description`)}
              control={toggle(name, checked, t(`reminders.reading.${key}.title`))}
            />
          ))}
          <SettingsRow
            title={t("reminders.reading.time.title")}
            description={t("reminders.reading.time.description")}
            control={
              <TimeField
                hideLabel
                label={t("reminders.reading.time.title")}
                hoursLabel={t("reminders.editor.hours")}
                minutesLabel={t("reminders.editor.minutes")}
                value={reading.time}
                minuteStep={5}
                disabled={reading.busy || !reading.active}
                onChange={(time) => void reading.setTime(time)}
              />
            }
          />
        </>
      )}
    </SettingsGroup>
  );
}
