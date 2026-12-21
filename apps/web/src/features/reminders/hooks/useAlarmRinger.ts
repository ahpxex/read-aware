/**
 * Desktop alarms: the shell raises the window and keeps each ringing alarm
 * until it is stopped or snoozed; the window shows the earliest and chimes
 * while any rings. Read on load too, so an alarm that rang before the page
 * listened (a cold start, a reload) still rings here.
 *
 * The list is read again after every change (a new alarm, a Stop, a Snooze),
 * and those reads can answer out of order: a read never lands over one issued
 * after it, so a slow read from before an alarm rang cannot take that alarm
 * off the screen.
 */
import { useEffect, useRef, useState } from "react";
import { useToast } from "@read-aware/ui";
import { describeError } from "@/i18n/describe-error";
import { createLogger } from "@/platform/logger";
import { reminderDelivery, type RingingAlarm } from "@/platform/reminder-delivery";
import { startAlarmTone } from "../lib/alarm-tone";

const log = createLogger("reminders");

/** How long Snooze waits. */
export const SNOOZE_MINUTES = 10;

export function useAlarmRinger() {
  const { toast } = useToast();
  const [ringing, setRinging] = useState<RingingAlarm[]>([]);
  const [busy, setBusy] = useState(false);
  const reads = useRef({ issued: 0, landed: 0 });
  const sounding = ringing.length > 0;

  const read = async () => {
    const request = ++reads.current.issued;
    try {
      const alarms = await reminderDelivery.ringing();
      if (request < reads.current.landed) return;
      reads.current.landed = request;
      setRinging(alarms);
    } catch (error) {
      // The alarm's system notification still rang; only the in-window ringer is missing.
      log.error("Reading the ringing alarms failed", error);
    }
  };

  useEffect(() => {
    void read();
    return reminderDelivery.onAlarm(() => void read());
  }, []);

  useEffect(() => {
    if (!sounding) return;
    const tone = startAlarmTone();
    return () => tone.stop();
  }, [sounding]);

  const act = async (what: string, action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      log.error(`${what} failed`, error);
      toast({ variant: "destructive", description: describeError(error).body });
    } finally {
      setBusy(false);
      await read();
    }
  };

  return {
    alarm: ringing[0] ?? null,
    busy,
    stop: (alarm: RingingAlarm) => act("Stopping an alarm", () => reminderDelivery.stopAlarm(alarm.reminderId)),
    snooze: (alarm: RingingAlarm) =>
      act("Snoozing an alarm", () => reminderDelivery.snooze(alarm.reminderId, SNOOZE_MINUTES)),
  };
}
