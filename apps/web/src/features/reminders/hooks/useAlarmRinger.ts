/**
 * Desktop alarms: the shell raises the window and hands over each alarm that
 * rings; the window chimes until the reader stops or snoozes it. Alarms that
 * ring together queue, the earliest shown first.
 */
import { useEffect, useState } from "react";
import { useToast } from "@read-aware/ui";
import { describeError } from "../../../i18n/describe-error";
import { createLogger } from "../../../platform/logger";
import { reminderDelivery, type RingingAlarm } from "../../../platform/reminder-delivery";
import { startAlarmTone } from "../lib/alarm-tone";

const log = createLogger("reminders");

/** How long Snooze waits. */
export const SNOOZE_MINUTES = 10;

export function useAlarmRinger() {
  const { toast } = useToast();
  const [ringing, setRinging] = useState<RingingAlarm[]>([]);
  const [busy, setBusy] = useState(false);
  const sounding = ringing.length > 0;

  useEffect(
    () =>
      reminderDelivery.onAlarm((alarm) =>
        setRinging((current) =>
          current.some((entry) => entry.reminderId === alarm.reminderId && entry.at === alarm.at)
            ? current
            : [...current, alarm].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
        ),
      ),
    [],
  );

  useEffect(() => {
    if (!sounding) return;
    const tone = startAlarmTone();
    return () => tone.stop();
  }, [sounding]);

  const dismiss = (alarm: RingingAlarm) => setRinging((current) => current.filter((entry) => entry !== alarm));

  return {
    alarm: ringing[0] ?? null,
    busy,
    stop: dismiss,
    async snooze(alarm: RingingAlarm) {
      if (busy) return;
      setBusy(true);
      try {
        await reminderDelivery.snooze(alarm.reminderId, SNOOZE_MINUTES);
        dismiss(alarm);
      } catch (error) {
        log.error("Snoozing an alarm failed", error);
        toast({ variant: "destructive", description: describeError(error).body });
      } finally {
        setBusy(false);
      }
    },
  };
}
