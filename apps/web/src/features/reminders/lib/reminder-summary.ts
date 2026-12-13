/**
 * How a reminder's schedule reads in a list: "Every day at 21:00",
 * "Mon, Wed at 08:30", "Dec 14, 21:00". Pure; the caller passes its
 * translator and locale.
 */
import type { TFunction } from "i18next";
import { isDailySchedule, type ReminderSchedule, type ReminderWeekday } from "@read-aware/core";
import { dateFormatter } from "../../../i18n/format";

/** A Monday-based reference week (2001-01-01 was a Monday). */
const referenceDay = (weekday: ReminderWeekday) => new Date(Date.UTC(2001, 0, weekday, 12));

export function weekdayName(weekday: ReminderWeekday, locale: string, width: "short" | "long" = "short"): string {
  return dateFormatter(locale, { weekday: width, timeZone: "UTC" }).format(referenceDay(weekday));
}

/** A wall-clock `HH:MM` in the locale's own time style. */
export function wallTime(time: string, locale: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  return dateFormatter(locale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(
    new Date(Date.UTC(2001, 0, 1, hours, minutes)),
  );
}

/** A moment in this device's zone, with the year only when it is not this one. */
export function momentLabel(at: string | Date, locale: string, now = new Date()): string {
  const date = typeof at === "string" ? new Date(at) : at;
  return dateFormatter(locale, {
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function scheduleSummary(
  schedule: ReminderSchedule,
  t: TFunction<"settings">,
  locale: string,
  now = new Date(),
): string {
  if (schedule.kind === "once") return momentLabel(schedule.at, locale, now);
  const time = wallTime(schedule.time, locale);
  if (isDailySchedule(schedule)) return t("reminders.schedule.daily", { time });
  const weekdays = schedule.weekdays.map((day) => weekdayName(day, locale)).join(t("reminders.schedule.separator"));
  return t("reminders.schedule.weekly", { weekdays, time });
}

type WeekInfoLocale = Intl.Locale & { getWeekInfo?: () => { firstDay?: number }; weekInfo?: { firstDay?: number } };

/** The ISO weekdays in the order the locale's week runs (Sunday first in the US, Monday in most of Europe). */
export function weekdayOrder(locale: string): ReminderWeekday[] {
  let first = 1;
  try {
    const info = new Intl.Locale(locale) as WeekInfoLocale;
    const day = info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay;
    if (typeof day === "number" && day >= 1 && day <= 7) first = day;
  } catch {
    // An unknown tag keeps the ISO week, which starts on Monday.
  }
  return Array.from({ length: 7 }, (_, index) => (((first - 1 + index) % 7) + 1) as ReminderWeekday);
}
