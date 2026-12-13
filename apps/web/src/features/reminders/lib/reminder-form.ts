/**
 * The reminder editor's form state and its conversion to and from the stored
 * fields. A one-off is picked as a local date and time and stored as the
 * instant they name in this device's zone; a repeating reminder keeps its
 * wall-clock time, which every device reads in its own zone.
 */
import {
  EVERY_WEEKDAY,
  isDailySchedule,
  normalizeReminderNote,
  normalizeReminderTitle,
  type Reminder,
  type ReminderFields,
  type ReminderWeekday,
} from "@read-aware/core";

export type ReminderRepeat = "once" | "daily" | "weekly";

export type ReminderForm = {
  title: string;
  note: string;
  repeat: ReminderRepeat;
  /** `YYYY-MM-DD`, local (one-off only). */
  date: string;
  /** `HH:MM`, local. */
  time: string;
  /** ISO weekdays (weekly only). */
  weekdays: ReminderWeekday[];
  alarm: boolean;
  /** Kept as set; the editor does not choose a book. */
  bookId?: string;
};

export type ReminderFormError = "title" | "note" | "date" | "past" | "weekdays";

const pad = (value: number) => String(value).padStart(2, "0");

export function localDate(at: Date): string {
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

export function localTime(at: Date): string {
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** ISO weekday (1 = Monday … 7 = Sunday) of a local date. */
export function isoWeekday(at: Date): ReminderWeekday {
  return (((at.getDay() + 6) % 7) + 1) as ReminderWeekday;
}

/** A fresh form: the next whole hour, today or tomorrow. */
export function newReminderForm(now = new Date()): ReminderForm {
  const next = new Date(now);
  next.setMinutes(0, 0, 0);
  next.setHours(next.getHours() + 1);
  return {
    title: "",
    note: "",
    repeat: "once",
    date: localDate(next),
    time: localTime(next),
    weekdays: [isoWeekday(next)],
    alarm: false,
  };
}

export function formFromReminder(reminder: Reminder): ReminderForm {
  const base = {
    title: reminder.title,
    note: reminder.note ?? "",
    alarm: reminder.alarm,
    ...(reminder.bookId ? { bookId: reminder.bookId } : {}),
  };
  const { schedule } = reminder;
  if (schedule.kind === "once") {
    const at = new Date(schedule.at);
    return { ...base, repeat: "once", date: localDate(at), time: localTime(at), weekdays: [isoWeekday(at)] };
  }
  return {
    ...base,
    repeat: isDailySchedule(schedule) ? "daily" : "weekly",
    date: localDate(new Date()),
    time: schedule.time,
    weekdays: [...schedule.weekdays],
  };
}

/** The local instant a date and time name, or null when they name none. */
export function localInstant(date: string, time: string): Date | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  const clock = /^(\d{2}):(\d{2})$/u.exec(time);
  if (!day || !clock) return null;
  const [year, month, dayOfMonth, hours, minutes] = [day[1], day[2], day[3], clock[1], clock[2]].map(Number);
  const at = new Date(year, month - 1, dayOfMonth, hours, minutes);
  // `Date` rolls an impossible day (Feb 30) into the next month; that is not
  // the date the reader picked. A skipped DST hour moves the clock instead,
  // and still names the reader's day.
  if (
    Number.isNaN(at.getTime()) ||
    at.getFullYear() !== year ||
    at.getMonth() !== month - 1 ||
    at.getDate() !== dayOfMonth
  )
    return null;
  return at;
}

/** The stored fields, or the first field the reader must fix. */
export function fieldsFromForm(
  form: ReminderForm,
  now = new Date(),
): { fields: ReminderFields } | { error: ReminderFormError } {
  const title = normalizeReminderTitle(form.title);
  if (!title) return { error: "title" };
  const note = normalizeReminderNote(form.note);
  if (note === null) return { error: "note" };
  const common = {
    title,
    ...(note ? { note } : {}),
    alarm: form.alarm,
    ...(form.bookId ? { bookId: form.bookId } : {}),
  };
  if (form.repeat === "once") {
    const at = localInstant(form.date, form.time);
    if (!at) return { error: "date" };
    if (at.getTime() <= now.getTime()) return { error: "past" };
    return { fields: { ...common, schedule: { kind: "once", at: at.toISOString() } } };
  }
  const weekdays = form.repeat === "daily" ? [...EVERY_WEEKDAY] : [...new Set(form.weekdays)].sort((a, b) => a - b);
  if (weekdays.length === 0) return { error: "weekdays" };
  return { fields: { ...common, schedule: { kind: "weekly", time: form.time, weekdays } } };
}
