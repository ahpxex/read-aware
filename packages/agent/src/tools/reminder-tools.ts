/**
 * Reminders the reader asks for — "remind me in 20 minutes", "every weekday
 * at 7, as an alarm". They are the reader's synced data and ring on each of
 * their devices that receives reminders. The assistant never sets one on its
 * own initiative: only when the reader asks in this conversation.
 *
 * Times cross this boundary as the device's local wall time; the tool turns a
 * one-off's local date and time into an instant here, in the device's zone.
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  AppError,
  EVERY_WEEKDAY,
  isDailySchedule,
  reminderLocalInstant,
  REMINDER_NOTE_MAX,
  REMINDER_TITLE_MAX,
  type Reminder,
  type ReminderFields,
  type ReminderSchedule,
  type ReminderWeekday,
} from "@read-aware/core";
import { arr, bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { RuntimeDeps } from "../ports";
import type { ThreadScope } from "../thread-scope";
import { threadScopeKey } from "../thread-scope";
import { normalizeBookIdParam } from "./current-book";
import { textResult } from "./tool-result";
import { requestUserInteraction } from "./user-interaction";

const WEEKDAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const pad = (value: number) => String(value).padStart(2, "0");

/** `2030-01-07 09:30 Mon`, in the device's zone. */
export function localWallTime(at: Date): string {
  const weekday = WEEKDAY_NAMES[(at.getDay() + 6) % 7];
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())} ${weekday}`;
}

function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
  } catch {
    // An engine without Intl time zones still reports local wall times.
    return "local";
  }
}

function scheduleView(schedule: ReminderSchedule) {
  if (schedule.kind === "once") return { repeat: "once" as const, at: localWallTime(new Date(schedule.at)) };
  if (isDailySchedule(schedule)) return { repeat: "daily" as const, time: schedule.time };
  return { repeat: "weekly" as const, time: schedule.time, weekdays: schedule.weekdays };
}

function summary(reminder: Reminder) {
  return {
    id: reminder.id,
    title: reminder.title,
    ...(reminder.note ? { note: reminder.note } : {}),
    ...scheduleView(reminder.schedule),
    alarm: reminder.alarm,
    enabled: reminder.enabled,
    ...(reminder.bookId ? { bookId: reminder.bookId } : {}),
    setBy: reminder.origin,
    nextRing: reminder.enabled && reminder.nextAt ? localWallTime(new Date(reminder.nextAt)) : null,
  };
}

const clock = () => ({ now: localWallTime(new Date()), timeZone: deviceTimeZone() });

type SetReminderParams = {
  reminderId?: string;
  title: string;
  note?: string;
  repeat?: "once" | "daily" | "weekly";
  inMinutes?: number;
  date?: string;
  time?: string;
  weekdays?: number[];
  alarm?: boolean;
  bookId?: string;
};

function invalid(detail: string): AppError {
  return new AppError("reminders/invalid-input", detail);
}

/** The schedule the parameters describe, in the device's zone. */
export function scheduleFromParams(params: SetReminderParams, now = new Date()): ReminderSchedule {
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
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const at = reminderLocalInstant(params.date ?? today, params.time);
    if (!at) throw invalid("date must be YYYY-MM-DD and time HH:MM (24-hour), naming a real local moment");
    if (at.getTime() <= now.getTime())
      throw new AppError(
        "reminders/in-the-past",
        `${localWallTime(at)} has already passed (now ${localWallTime(now)})`,
      );
    return { kind: "once", at: at.toISOString() };
  }
  if (params.inMinutes !== undefined || params.date !== undefined)
    throw invalid("inMinutes and date are for repeat=once only");
  if (!params.time) throw invalid("A repeating reminder needs time (HH:MM)");
  const weekdays =
    repeat === "daily"
      ? [...EVERY_WEEKDAY]
      : ([...new Set(params.weekdays ?? [])].sort((a, b) => a - b) as ReminderWeekday[]);
  if (weekdays.length === 0) throw invalid("repeat=weekly needs weekdays (1 = Monday … 7 = Sunday)");
  return { kind: "weekly", time: params.time, weekdays };
}

export function buildReminderTools(scope: ThreadScope, deps: RuntimeDeps): AgentTool[] {
  const listReminders: AgentTool = {
    name: "list_reminders",
    label: "List reminders",
    description:
      "List the reader's reminders (system notifications or alarms they asked for), with each one's schedule and next ring in the device's local time, and the device's current local date, time and time zone. Use it to answer questions about reminders, to find an id for set_reminder or manage_reminder, or to learn today's date before setting a reminder for a named day.",
    parameters: obj({}),
    execute: async (_id, _params, signal) => {
      signal?.throwIfAborted();
      const reminders = await deps.reminders.list();
      return textResult({ ...clock(), reminders: reminders.map(summary) });
    },
  };

  const setReminder: AgentTool = {
    name: "set_reminder",
    label: "Set reminder",
    description:
      "Create a reminder, or change one (pass reminderId), ONLY when the reader explicitly asks to be reminded or to change a reminder in this conversation — never on your own initiative, as a suggestion you then act on, or to follow up on something yourself. It rings as a system notification on each of the reader's devices that receives reminders; alarm=true keeps ringing until stopped. Times are the device's local wall time: for a one-off pass inMinutes (\"in 20 minutes\") or time HH:MM with an optional date YYYY-MM-DD (today when omitted; call list_reminders first if you do not know today's date). repeat=daily needs time; repeat=weekly needs time and weekdays (ISO, 1 = Monday … 7 = Sunday). bookId links the reminder to a book so tapping it opens that book; pass it only when the reader ties the reminder to a book. Changing a reminder replaces all of its fields: pass the ones to keep too.",
    parameters: obj({
      reminderId: opt(str({ description: "Change this reminder instead of creating one" })),
      title: str({ minLength: 1, maxLength: REMINDER_TITLE_MAX, description: "What to be reminded of, short" }),
      note: opt(str({ maxLength: REMINDER_NOTE_MAX })),
      repeat: opt(oneOf(["once", "daily", "weekly"], { description: "Defaults to once" })),
      inMinutes: opt(
        int({ minimum: 1, maximum: 60 * 24 * 7, description: "One-off: ring this many minutes from now" }),
      ),
      date: opt(str({ description: "One-off: local date YYYY-MM-DD; today when omitted" })),
      time: opt(str({ description: "Local wall time HH:MM, 24-hour" })),
      weekdays: opt(arr(int({ minimum: 1, maximum: 7 }), { maxItems: 7 })),
      alarm: opt(bool({ description: "Ring as an alarm until stopped, instead of a notification" })),
      bookId: opt(str()),
    }),
    executionMode: "sequential",
    execute: async (_id, params, signal) => {
      signal?.throwIfAborted();
      const input = params as SetReminderParams;
      const bookId = normalizeBookIdParam(input.bookId);
      if (bookId && !(await deps.library.getBook(bookId)))
        throw new AppError("reader/book-not-found", `book not found: ${bookId}`);
      const fields: ReminderFields = {
        title: input.title,
        ...(input.note?.trim() ? { note: input.note } : {}),
        schedule: scheduleFromParams(input),
        alarm: input.alarm === true,
        ...(bookId ? { bookId } : {}),
      };
      signal?.throwIfAborted();
      const reminder = input.reminderId
        ? await deps.reminders.update(input.reminderId, fields)
        : await deps.reminders.create(fields);
      return textResult({ saved: true, ...clock(), reminder: summary(reminder) });
    },
  };

  const manageReminder: AgentTool = {
    name: "manage_reminder",
    label: "Manage reminder",
    description:
      "Turn one reminder on or off, or delete it, by the id list_reminders returned, when the reader asks. Turning off keeps it for later; delete removes it from all of the reader's devices — the host ALWAYS asks the reader for permission first.",
    parameters: obj({
      action: oneOf(["enable", "disable", "delete"]),
      reminderId: str(),
    }),
    executionMode: "sequential",
    execute: async (toolCallId, params, signal, onUpdate) => {
      signal?.throwIfAborted();
      const { action, reminderId } = params as { action: "enable" | "disable" | "delete"; reminderId: string };
      const reminder = (await deps.reminders.list()).find((entry) => entry.id === reminderId);
      if (!reminder) throw new AppError("reminders/not-found", `reminder not found: ${reminderId}`);
      if (action !== "delete") {
        await deps.reminders.setEnabled(reminderId, action === "enable");
        return textResult({ reminderId, enabled: action === "enable" });
      }
      const { answer, details } = await requestUserInteraction({
        deps,
        toolCallId,
        threadKey: threadScopeKey(scope),
        request: { kind: "permission", action: "delete-reminder", subject: reminder.title },
        signal,
        onUpdate,
      });
      if (answer.cancelled || answer.optionId !== "approve")
        return { ...textResult({ deleted: false, reason: "User declined." }), details };
      await deps.reminders.remove(reminderId);
      return { ...textResult({ deleted: true, reminderId }), details };
    },
  };

  return [listReminders, setReminder, manageReminder];
}
