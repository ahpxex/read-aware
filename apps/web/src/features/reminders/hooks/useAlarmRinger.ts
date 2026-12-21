/**
 * Desktop alarms: the shell raises the window and keeps each ringing alarm
 * until it is stopped or snoozed; the window shows the earliest and chimes
 * while any rings. Read on load too, so an alarm that rang before the page
 * listened (a cold start, a reload) still rings here.
 *
 * The list is read again after every change (a new alarm, a Stop, a Snooze),
 * and those reads can answer out of order: a read never lands over one issued
 * after it, so a slow read from before an alarm rang cannot take that alarm
 * off the screen. Each alarm that starts ringing starts the chime afresh, so
 * one that rings while another has rung itself silent is still heard.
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

/** One ringing of an alarm: a snoozed alarm ringing again is a new one. */
const ringingKey = (alarm: RingingAlarm) => `${alarm.reminderId}@${alarm.at}`;

export function useAlarmRinger() {
  const { toast } = useToast();
  const [ringing, setRinging] = useState<RingingAlarm[]>([]);
  /** Counts alarms that started ringing; each one restarts the chime. */
  const [arrivals, setArrivals] = useState(0);
  const [busy, setBusy] = useState(false);
  const reads = useRef({ issued: 0, landed: 0 });
  const heard = useRef(new Set<string>());
  const sounding = ringing.length > 0;

  const read = async () => {
    const request = ++reads.current.issued;
    try {
      const alarms = await reminderDelivery.ringing();
      if (request < reads.current.landed) return;
      reads.current.landed = request;
      const keys = new Set(alarms.map(ringingKey));
      if ([...keys].some((key) => !heard.current.has(key))) setArrivals((count) => count + 1);
      heard.current = keys;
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
  }, [sounding, arrivals]);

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
