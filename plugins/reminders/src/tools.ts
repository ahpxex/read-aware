/**
 * The Agent's reminders — "remind me in 20 minutes", "every weekday at 7, as
 * an alarm". They are the reader's synced data and ring on each of their
 * devices that receives reminders. The Agent never sets one on its own
 * initiative: only when the reader asks in this conversation. Every write
 * records the Agent's act (`as: "agent"`), so the reminder shows as set by it.
 *
 * Times cross this boundary as the device's local wall time; a one-off's local
 * date and time become an instant here, in the device's zone.
 */
import type { PluginContext } from "@read-aware/plugin-types";
import {
  type AgentScheduleParams,
  deviceTimeZone,
  localWallTime,
  NOTE_MAX,
  type Reminder,
  type ReminderFields,
  ReminderInputError,
  scheduleFromParams,
  scheduleView,
  TITLE_MAX,
} from "./schedule";
import { localized } from "./strings";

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

const invalid = (detail: string) => new ReminderInputError("reminders/invalid-input", detail);

type SetParams = AgentScheduleParams & {
  reminderId?: string;
  title: string;
  note?: string;
  alarm?: boolean;
  bookId?: string;
};

function optionalString(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw invalid(`${key} must be a string`);
  return value;
}

/** The model's arguments, checked against the schema the host offered it. */
export function readSetParams(params: Record<string, unknown>): SetParams {
  const title = optionalString(params, "title");
  if (!title?.trim()) throw invalid("title is required");
  const repeat = params.repeat;
  if (repeat !== undefined && repeat !== "once" && repeat !== "daily" && repeat !== "weekly")
    throw invalid("repeat must be once, daily or weekly");
  const inMinutes = params.inMinutes;
  if (
    inMinutes !== undefined &&
    (typeof inMinutes !== "number" || !Number.isInteger(inMinutes) || inMinutes < 1 || inMinutes > 60 * 24 * 7)
  )
    throw invalid("inMinutes must be a whole number from 1 to 10080");
  const weekdays = params.weekdays;
  if (
    weekdays !== undefined &&
    (!Array.isArray(weekdays) || weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7))
  )
    throw invalid("weekdays must be ISO weekdays, 1 = Monday … 7 = Sunday");
  if (params.alarm !== undefined && typeof params.alarm !== "boolean") throw invalid("alarm must be a boolean");
  return {
    reminderId: optionalString(params, "reminderId"),
    title,
    note: optionalString(params, "note"),
    repeat,
    inMinutes: inMinutes as number | undefined,
    date: optionalString(params, "date"),
    time: optionalString(params, "time"),
    weekdays: weekdays as number[] | undefined,
    alarm: params.alarm as boolean | undefined,
    bookId: optionalString(params, "bookId")?.trim() || undefined,
  };
}

export function registerReminderTools(ctx: PluginContext): void {
  const tools = ctx.contributions.agentTools;
  const reminders = ctx.domains.reminders;
  if (!tools || !reminders?.commands) throw new Error("Reminders need agent:tools and reminders:write");
  const commands = reminders.commands;
  const asAgent = { as: "agent" } as const;

  const find = async (id: unknown): Promise<Reminder> => {
    if (typeof id !== "string" || !id) throw invalid("reminderId is required");
    const reminder = await reminders.queries.get(id);
    if (!reminder)
      throw Object.assign(new Error(`reminder not found: ${id}`), { code: "reminders/not-found" as const });
    return reminder;
  };

  tools.register({
    name: "list",
    label: localized("toolList"),
    description:
      "List the reader's reminders (system notifications or alarms they asked for), with each one's schedule and next ring in the device's local time, and the device's current local date, time and time zone. Use it to answer questions about reminders, to find an id for set, set_enabled or delete, or to learn today's date before setting a reminder for a named day.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => ({ ...clock(), reminders: (await reminders.queries.list()).map(summary) }),
  });

  tools.register({
    name: "set",
    label: localized("toolSet"),
    description:
      "Create a reminder, or change one (pass reminderId), ONLY when the reader explicitly asks to be reminded or to change a reminder in this conversation — never on your own initiative, as a suggestion you then act on, or to follow up on something yourself. It rings as a system notification on each of the reader's devices that receives reminders; alarm=true keeps ringing until stopped. Times are the device's local wall time: for a one-off pass inMinutes (\"in 20 minutes\") or time HH:MM with an optional date YYYY-MM-DD (today when omitted; call list first if you do not know today's date). repeat=daily needs time; repeat=weekly needs time and weekdays (ISO, 1 = Monday … 7 = Sunday). bookId links the reminder to a book so tapping it opens that book; pass it only when the reader ties the reminder to a book. Changing a reminder replaces all of its fields: pass the ones to keep too.",
    parameters: {
      type: "object",
      properties: {
        reminderId: { type: "string", description: "Change this reminder instead of creating one" },
        title: { type: "string", minLength: 1, maxLength: TITLE_MAX, description: "What to be reminded of, short" },
        note: { type: "string", maxLength: NOTE_MAX },
        repeat: { type: "string", enum: ["once", "daily", "weekly"], description: "Defaults to once" },
        inMinutes: {
          type: "integer",
          minimum: 1,
          maximum: 60 * 24 * 7,
          description: "One-off: ring this many minutes from now",
        },
        date: { type: "string", description: "One-off: local date YYYY-MM-DD; today when omitted" },
        time: { type: "string", description: "Local wall time HH:MM, 24-hour" },
        weekdays: { type: "array", items: { type: "integer", minimum: 1, maximum: 7 }, maxItems: 7 },
        alarm: { type: "boolean", description: "Ring as an alarm until stopped, instead of a notification" },
        bookId: { type: "string" },
      },
      required: ["title"],
      additionalProperties: false,
    },
    execute: async (raw) => {
      const params = readSetParams(raw);
      if (params.bookId) {
        const book = ctx.domains.library ? await ctx.domains.library.queries.books.get(params.bookId) : null;
        if (!book)
          throw Object.assign(new Error(`book not found: ${params.bookId}`), {
            code: "reader/book-not-found" as const,
          });
      }
      const fields: ReminderFields = {
        title: params.title,
        ...(params.note?.trim() ? { note: params.note } : {}),
        schedule: scheduleFromParams(params),
        alarm: params.alarm === true,
        ...(params.bookId ? { bookId: params.bookId } : {}),
      };
      const reminder = params.reminderId
        ? await commands.update((await find(params.reminderId)).id, fields, asAgent)
        : await commands.create(fields, asAgent);
      return { saved: true, ...clock(), reminder: summary(reminder) };
    },
  });

  tools.register({
    name: "set_enabled",
    label: localized("toolSetEnabled"),
    description:
      "Turn one reminder on or off by the id list returned, when the reader asks. Turning off keeps it for later.",
    parameters: {
      type: "object",
      properties: { reminderId: { type: "string" }, enabled: { type: "boolean" } },
      required: ["reminderId", "enabled"],
      additionalProperties: false,
    },
    execute: async (params) => {
      if (typeof params.enabled !== "boolean") throw invalid("enabled must be a boolean");
      const reminder = await find(params.reminderId);
      await commands.setEnabled(reminder.id, params.enabled, asAgent);
      return { reminderId: reminder.id, enabled: params.enabled };
    },
  });

  tools.register({
    name: "delete",
    label: localized("toolDelete"),
    approval: "required",
    description:
      "Delete one reminder, when the reader asks, by the id and title list returned. It is removed from all of the reader's devices; the host first asks the reader, showing the title.",
    parameters: {
      type: "object",
      properties: {
        reminderId: { type: "string" },
        title: { type: "string", description: "The reminder's title exactly as list returned it" },
      },
      required: ["reminderId", "title"],
      additionalProperties: false,
    },
    execute: async (params) => {
      const reminder = await find(params.reminderId);
      // The reader approved the title they were shown; never delete a different reminder.
      if (params.title !== reminder.title) throw invalid("title does not match this reminder; call list again");
      await commands.remove(reminder.id, asAgent);
      return { deleted: true, reminderId: reminder.id, title: reminder.title };
    },
  });
}
