/**
 * Reminders: a moment the reader asked to be told about, delivered as a
 * system notification or, with `alarm`, as an alarm that rings until stopped.
 *
 * Reminders are library data: `reminder.*` events project the `reminders`
 * table and roam with the event log, so a reminder set on one device rings on
 * every device that receives reminders. What a device has scheduled or already
 * delivered is device-local state kept by the native shell, never an event.
 * Native storage re-checks the same shape (crates/store/src/storage/reminders.rs)
 * and computes the occurrences (`nextAt`) in the device's own time zone.
 *
 * The schedule grammar is the narrowest the delivery platforms share (iOS
 * AlarmKit): one absolute instant, or a wall-clock time on chosen weekdays.
 */
import { AppError } from "./errors";
import type { EventOrigin } from "./entities";

/** ISO weekday: 1 = Monday … 7 = Sunday. */
export type ReminderWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type ReminderSchedule =
  /** Once, at an absolute instant (ISO-8601, UTC). */
  | { kind: "once"; at: string }
  /** Every chosen weekday at a local wall-clock time `HH:MM` (24-hour). Each
   * device rings at that time in its own time zone; all seven days = daily. */
  | { kind: "weekly"; time: string; weekdays: ReminderWeekday[] };

/** The editable part of a reminder — what `reminder.created` / `reminder.updated` carry. */
export type ReminderFields = {
  title: string;
  note?: string;
  schedule: ReminderSchedule;
  /** Rings as an alarm (overrides silent mode / focus where the platform allows) instead of a notification. */
  alarm: boolean;
  /** The book the reminder opens when its notification is tapped. Follows book merges; cleared when the book is removed. */
  bookId?: string;
};

export type Reminder = ReminderFields & {
  id: string;
  enabled: boolean;
  /** Who set it: the reader, the agent at the reader's request, or a plugin. */
  origin: EventOrigin;
  createdAt: string;
  updatedAt: string;
  /** The next time it rings on this device; absent when it never will again (a past one-off, or disabled). */
  nextAt?: string;
};

export const REMINDER_TITLE_MAX = 120;
export const REMINDER_NOTE_MAX = 1000;
const ID_MAX = 128;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/u;
/** `Date.parse` accepts far more than ISO-8601; the store accepts RFC 3339 instants only. */
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/u;

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function invalid(detail: string): AppError {
  return new AppError("reminders/invalid-input", `Invalid reminder: ${detail}`);
}

/** A display title: whitespace collapsed, 1..120 characters. */
export function normalizeReminderTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const title = value.replace(/\s+/gu, " ").trim();
  return title && title.length <= REMINDER_TITLE_MAX ? title : null;
}

/** An optional note: trimmed, at most 1000 characters; blank = none. */
export function normalizeReminderNote(value: unknown): string | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return null;
  const note = value.trim();
  if (!note) return undefined;
  return note.length <= REMINDER_NOTE_MAX ? note : null;
}

/**
 * The canonical schedule, or null for a shape no platform can deliver. A
 * one-off instant is re-serialized in UTC; weekdays are sorted and deduplicated.
 */
export function normalizeReminderSchedule(raw: unknown): ReminderSchedule | null {
  if (!isObject(raw)) return null;
  if (raw.kind === "once") {
    if (Object.keys(raw).some((key) => key !== "kind" && key !== "at")) return null;
    if (typeof raw.at !== "string" || !INSTANT_PATTERN.test(raw.at)) return null;
    const ms = Date.parse(raw.at);
    if (!Number.isFinite(ms)) return null;
    return { kind: "once", at: new Date(ms).toISOString() };
  }
  if (raw.kind === "weekly") {
    if (Object.keys(raw).some((key) => !["kind", "time", "weekdays"].includes(key))) return null;
    if (typeof raw.time !== "string" || !TIME_PATTERN.test(raw.time)) return null;
    if (!Array.isArray(raw.weekdays) || raw.weekdays.length === 0) return null;
    const days = new Set<ReminderWeekday>();
    for (const day of raw.weekdays) {
      if (!Number.isInteger(day) || (day as number) < 1 || (day as number) > 7) return null;
      days.add(day as ReminderWeekday);
    }
    return { kind: "weekly", time: raw.time, weekdays: [...days].sort((a, b) => a - b) };
  }
  return null;
}

/** The canonical fields, or a `reminders/invalid-input` error naming the first bad one. */
export function normalizeReminderFields(raw: unknown): ReminderFields {
  if (!isObject(raw)) throw invalid("fields");
  const title = normalizeReminderTitle(raw.title);
  if (!title) throw invalid("title");
  const note = normalizeReminderNote(raw.note);
  if (note === null) throw invalid("note");
  const schedule = normalizeReminderSchedule(raw.schedule);
  if (!schedule) throw invalid("schedule");
  if (raw.alarm !== undefined && typeof raw.alarm !== "boolean") throw invalid("alarm");
  let bookId: string | undefined;
  if (raw.bookId !== undefined && raw.bookId !== null) {
    if (typeof raw.bookId !== "string" || !raw.bookId.trim() || raw.bookId.length > ID_MAX) throw invalid("bookId");
    bookId = raw.bookId;
  }
  return {
    title,
    ...(note ? { note } : {}),
    schedule,
    alarm: raw.alarm === true,
    ...(bookId ? { bookId } : {}),
  };
}

/** All seven weekdays — a "daily" weekly schedule. */
export const EVERY_WEEKDAY: readonly ReminderWeekday[] = [1, 2, 3, 4, 5, 6, 7];

export function isDailySchedule(schedule: ReminderSchedule): boolean {
  return schedule.kind === "weekly" && schedule.weekdays.length === 7;
}

/**
 * The instant a local calendar date (`YYYY-MM-DD`) and wall time (`HH:MM`)
 * name in this device's zone, or null when they name none. `Date` rolls an
 * impossible day (Feb 30) into the next month, which is not the date asked
 * for; a skipped DST hour moves the clock instead and still names that day.
 */
export function reminderLocalInstant(date: string, time: string): Date | null {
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
