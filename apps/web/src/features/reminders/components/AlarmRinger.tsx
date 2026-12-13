import { Alarm } from "@phosphor-icons/react";
import { Button, Dialog } from "@read-aware/ui";
import { useLocale, useTranslation } from "../../../i18n";
import { SNOOZE_MINUTES, useAlarmRinger } from "../hooks/useAlarmRinger";
import { momentLabel } from "../lib/reminder-summary";

/** The desktop alarm: shown over everything while it rings. */
export function AlarmRinger() {
  const { t } = useTranslation("settings");
  const locale = useLocale();
  const { alarm, busy, stop, snooze } = useAlarmRinger();

  return (
    <Dialog open={alarm !== null} onClose={() => alarm && void stop(alarm)} aria-label={alarm?.title ?? ""}>
      {alarm && (
        <div className="flex flex-col items-center gap-4 text-center">
          <Alarm size={32} className="text-fg-muted" aria-hidden="true" />
          <div className="space-y-1">
            <p className="text-caption text-fg-muted">{momentLabel(alarm.at, locale)}</p>
            <h2 className="font-serif text-2xl leading-display text-fg">{alarm.title}</h2>
            {alarm.note && <p className="text-sm text-fg-muted">{alarm.note}</p>}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" disabled={busy} onClick={() => void snooze(alarm)}>
              {t("reminders.alarm.snooze", { minutes: SNOOZE_MINUTES })}
            </Button>
            <Button disabled={busy} onClick={() => void stop(alarm)} autoFocus>
              {t("reminders.alarm.stop")}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
