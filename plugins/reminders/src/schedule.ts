/**
 * Reminder schedules in the reader's terms, with no plugin context: the
 * editor form and its conversion to and from the stored fields, how a
 * schedule reads in a list, and the Agent's local wall times.
 *
 * A one-off is picked as a local date and time and stored as the instant they
 * name in this device's zone; a repeating reminder keeps its wall-clock time,
 * which every device reads in its own zone. The host re-checks every field it
 * stores (`normalizeReminderFields`); the limits here only word what the
 * reader must fix before it gets that far.
 */
import type { PluginFormValues, PluginRemindersDomain } from "@read-aware/plugin-types";

export type Reminder = Awaited<ReturnType<PluginRemindersDomain["queries"]["list"]>>[number];
export type ReminderFields = Parameters<NonNullable<PluginRemindersDomain["commands"]>["create"]>[0];
export type ReminderSchedule = ReminderFields["schedule"];
/** ISO weekday: 1 = Monday … 7 = Sunday. */
export type ReminderWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** The host's own limits (`REMINDER_TITLE_MAX`, `REMINDER_NOTE_MAX`, `REMINDERS_MAX`). */
export const TITLE_MAX = 120;
export const NOTE_MAX = 1000;
export const REMINDERS_MAX = 64;

export const EVERY_WEEKDAY: readonly ReminderWeekday[] = [1, 2, 3, 4, 5, 6, 7];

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

export function isDailySchedule(schedule: ReminderSchedule): boolean {
  return schedule.kind === "weekly" && schedule.weekdays.length === 7;
}

/**
 * The instant a local calendar date (`YYYY-MM-DD`) and wall time (`HH:MM`)
 * name in this device's zone, or null when they name none. `Date` rolls an
 * impossible day (Feb 30) into the next month, which is not the date asked
 * for; a skipped DST hour moves the clock instead and still names that day.
 */
export function localInstant(date: string, time: string): Date | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  const clock = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(time);
  if (!day || !clock) return null;
  const [year, month, dayOfMonth, hours, minutes] = [day[1], day[2], day[3], clock[1], clock[2]].map(Number);
  const at = new Date(year, month - 1, dayOfMonth, hours, minutes);
  if (
    Number.isNaN(at.getTime()) ||
    at.getFullYear() !== year ||
    at.getMonth() !== month - 1 ||
    at.getDate() !== dayOfMonth
  )
    return null;
  return at;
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

export function formFromReminder(reminder: Reminder, now = new Date()): ReminderForm {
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
    date: localDate(now),
    time: schedule.time,
    weekdays: [...schedule.weekdays],
  };
}

/** The form as the values of the editor's fields. */
export function formValues(form: ReminderForm): PluginFormValues {
  return {
    title: form.title,
    note: form.note,
    repeat: form.repeat,
    date: form.date,
    weekdays: form.weekdays.map(String),
    time: form.time,
    alarm: form.alarm,
  };
}

/** The editor's submitted values read back as a form; the book is not a field and stays as it was. */
export function formFromValues(values: PluginFormValues, bookId?: string): ReminderForm {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const repeat = values.repeat === "daily" || values.repeat === "weekly" ? values.repeat : "once";
  const weekdays = (Array.isArray(values.weekdays) ? values.weekdays : [])
    .map(Number)
    .filter((day): day is ReminderWeekday => Number.isInteger(day) && day >= 1 && day <= 7);
  return {
    title: text(values.title),
    note: text(values.note),
    repeat,
    date: text(values.date),
    time: text(values.time),
    weekdays,
    alarm: values.alarm === true,
    ...(bookId ? { bookId } : {}),
  };
}

/** The stored fields, or the first field the reader must fix. */
export function fieldsFromForm(
  form: ReminderForm,
  now = new Date(),
): { fields: ReminderFields } | { error: ReminderFormError } {
  const title = form.title.replace(/\s+/gu, " ").trim();
  if (!title || title.length > TITLE_MAX) return { error: "title" };
  const note = form.note.trim();
  if (note.length > NOTE_MAX) return { error: "note" };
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

// ─── How a schedule reads ───────────────────────────────────────────────────

/** A Monday-based reference week (2001-01-01 was a Monday). */
const referenceDay = (weekday: ReminderWeekday) => new Date(Date.UTC(2001, 0, weekday, 12));

export function weekdayName(weekday: ReminderWeekday, locale: string, width: "short" | "long" = "short"): string {
  return new Intl.DateTimeFormat(locale, { weekday: width, timeZone: "UTC" }).format(referenceDay(weekday));
}

/** A wall-clock `HH:MM` in the locale's own time style. */
export function wallTime(time: string, locale: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  return new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(
    new Date(Date.UTC(2001, 0, 1, hours, minutes)),
  );
}

/** A moment in this device's zone, with the year only when it is not this one. */
export function momentLabel(at: string | Date, locale: string, now = new Date()): string {
  const date = typeof at === "string" ? new Date(at) : at;
  return new Intl.DateTimeFormat(locale, {
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export type ScheduleWords = {
  /** "Every day at {time}". */
  daily: (time: string) => string;
  /** "{weekdays} at {time}". */
  weekly: (weekdays: string, time: string) => string;
  /** Between weekday names. */
  separator: string;
};

/** "Every day at 21:00", "Mon, Wed at 08:30", "Dec 14, 21:00". */
export function scheduleSummary(schedule: ReminderSchedule, words: ScheduleWords, locale: string, now = new Date()) {
  if (schedule.kind === "once") return momentLabel(schedule.at, locale, now);
  const time = wallTime(schedule.time, locale);
  if (isDailySchedule(schedule)) return words.daily(time);
  const weekdays = schedule.weekdays.map((day) => weekdayName(day as ReminderWeekday, locale)).join(words.separator);
  return words.weekly(weekdays, time);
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

// ─── The Agent's terms ──────────────────────────────────────────────────────

const WEEKDAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/** `2030-01-07 09:30 Mon`, in the device's zone. */
export function localWallTime(at: Date): string {
  const weekday = WEEKDAY_NAMES[(at.getDay() + 6) % 7];
  return `${localDate(at)} ${localTime(at)} ${weekday}`;
}

export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
  } catch {
    // An engine without Intl time zones still reports local wall times.
    return "local";
  }
}

/** A failure the Agent reads, under the host's stable reminder codes. */
export class ReminderInputError extends Error {
  constructor(
    readonly code: "reminders/invalid-input" | "reminders/in-the-past",
    message: string,
  ) {
    super(message);
  }
}

export type AgentScheduleParams = {
  repeat?: ReminderRepeat;
  inMinutes?: number;
  date?: string;
  time?: string;
  weekdays?: number[];
};

/** The schedule the Agent's parameters describe, in the device's zone. */
export function scheduleFromParams(params: AgentScheduleParams, now = new Date()): ReminderSchedule {
  const invalid = (detail: string) => new ReminderInputError("reminders/invalid-input", detail);
  const repeat = params.repeat ?? "once";
  if (repeat === "once") {
    if (params.inMinutes !== undefined) {
      if (params.date !== undefined || params.time !== undefined)
        throw invalid("Pass either inMinutes or date/time, not both");
      const at = new Date(now.getTime() + params.inMinutes * 60_000);
      at.setSeconds(0, 0);
      return { kind: "once", at: at.toISOString() };
    }
    if (!params.time) throw invalid("A one-time reminder needs time (with date), or inMinutes");
    const at = localInstant(params.date ?? localDate(now), params.time);
    if (!at) throw invalid("date must be YYYY-MM-DD and time HH:MM (24-hour), naming a real local moment");
    if (at.getTime() <= now.getTime())
      throw new ReminderInputError(
        "reminders/in-the-past",
        `${localWallTime(at)} has already passed (now ${localWallTime(now)})`,
      );
    return { kind: "once", at: at.toISOString() };
  }
  if (params.inMinutes !== undefined || params.date !== undefined)
    throw invalid("inMinutes and date are for repeat=once only");
  if (!params.time || !/^([01]\d|2[0-3]):([0-5]\d)$/u.test(params.time))
    throw invalid("A repeating reminder needs time (HH:MM, 24-hour)");
  const weekdays =
    repeat === "daily"
      ? [...EVERY_WEEKDAY]
      : ([...new Set(params.weekdays ?? [])].sort((a, b) => a - b) as ReminderWeekday[]);
  if (weekdays.length === 0) throw invalid("repeat=weekly needs weekdays (1 = Monday … 7 = Sunday)");
  return { kind: "weekly", time: params.time, weekdays };
}

/** How the Agent sees a schedule: local wall times, never instants. */
export function scheduleView(schedule: ReminderSchedule) {
  if (schedule.kind === "once") return { repeat: "once" as const, at: localWallTime(new Date(schedule.at)) };
  if (isDailySchedule(schedule)) return { repeat: "daily" as const, time: schedule.time };
  return { repeat: "weekly" as const, time: schedule.time, weekdays: schedule.weekdays };
}
