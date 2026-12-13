/**
 * Reminders — system notifications and alarms the reader set (`reminder.*`
 * events projected into the `reminders` table; packages/core/src/reminders.ts
 * owns the shape).
 *
 * Library data: reminders roam with the event log, so one set on any device
 * rings on every device that receives reminders. The native shell delivers
 * them (apps/desktop/src-tauri/src/reminders.rs) and computes `nextAt` in this
 * device's time zone; nothing here keeps a timer.
 *
 * Who may change what: the reader and the agent (acting on the reader's
 * request) may change any reminder; a plugin only the ones it created.
 */
import {
  AppError,
  normalizeReminderFields,
  type EventOrigin,
  type ProjectionInvalidation,
  type Reminder,
  type ReminderFields,
} from "@read-aware/core";
import { invoke } from "../platform/ipc";
import { isTauri } from "../platform/environment";
import { commitDomainEvents } from "../platform/domain-events";
import { actorOrigin, type DomainActor } from "../platform/domain-actor";
import { observeReminderInvalidation } from "./projection-invalidation";

/** At most this many reminders still to ring, so every device can schedule
 * them all (iOS keeps 64 pending notifications per app). A one-off that has
 * rung no longer counts; it stays listed until removed. */
export const REMINDERS_MAX = 64;

/** A one-off whose moment has passed: it will not ring again. */
export function isSpentReminder(reminder: Pick<Reminder, "schedule">, now = Date.now()): boolean {
  return reminder.schedule.kind === "once" && Date.parse(reminder.schedule.at) <= now;
}

/** Whether another reminder still to ring would pass the limit. */
export function remindersFull(reminders: readonly Reminder[], now = Date.now()): boolean {
  return reminders.filter((reminder) => !isSpentReminder(reminder, now)).length >= REMINDERS_MAX;
}

/** A plugin's own share of that limit, so no plugin can crowd out the reader's reminders. */
export const PLUGIN_REMINDERS_MAX = 16;

function limitReached(max = REMINDERS_MAX): AppError {
  return new AppError("reminders/limit", `At most ${max} reminders still to ring`);
}

/** Throws when one more reminder still to ring from `origin` would pass a limit. */
function assertRoom(reminders: readonly Reminder[], origin: DomainActor, now = Date.now()): void {
  if (remindersFull(reminders, now)) throw limitReached();
  const actor = actorOrigin(origin);
  if (!actor.startsWith("plugin:")) return;
  const own = reminders.filter((reminder) => reminder.origin === actor && !isSpentReminder(reminder, now));
  if (own.length >= PLUGIN_REMINDERS_MAX) throw limitReached(PLUGIN_REMINDERS_MAX);
}

export { observeReminderInvalidation };

const isOrigin = (value: unknown): value is EventOrigin =>
  value === "user" ||
  value === "agent" ||
  value === "system" ||
  (typeof value === "string" && value.startsWith("plugin:"));

/** Every reminder, oldest first, each with when it next rings on this device. */
export async function listReminders(): Promise<Reminder[]> {
  if (!isTauri()) return [];
  const rows = await invoke<Reminder[]>("reminders_list");
  return rows.filter((row) => isOrigin(row.origin));
}

export async function getReminder(id: string): Promise<Reminder | null> {
  return (await listReminders()).find((reminder) => reminder.id === id) ?? null;
}

function notFound(): AppError {
  return new AppError("reminders/not-found", "Reminder not found");
}

/** The reminder `origin` may change, or a not-found / permission error. */
async function changeable(id: string, origin: DomainActor): Promise<Reminder> {
  const reminder = await getReminder(id);
  if (!reminder) throw notFound();
  const actor = actorOrigin(origin);
  if (actor.startsWith("plugin:") && reminder.origin !== actor)
    throw new AppError("reminders/not-owner", "A plugin may only change the reminders it created");
  return reminder;
}

/** A one-off must still be ahead, or it would never ring. */
function assertRingable(fields: ReminderFields, now = Date.now()): void {
  if (fields.schedule.kind === "once" && Date.parse(fields.schedule.at) <= now)
    throw new AppError("reminders/in-the-past", "A one-time reminder must be in the future");
}

/** Reminder writes in this app run one at a time, so a limit check and the
 * commit it admits are never interleaved with another write. */
let writes: Promise<unknown> = Promise.resolve();
function serialized<T>(work: () => Promise<T>): Promise<T> {
  const run = writes.then(work, work);
  // The caller receives this write's failure through `run`; the queue only needs to move on.
  writes = run.catch(() => undefined);
  return run;
}

export async function createReminder(input: unknown, origin: DomainActor = "user"): Promise<Reminder> {
  const fields = normalizeReminderFields(input);
  assertRingable(fields);
  return serialized(async () => {
    assertRoom(await listReminders(), origin);
    const id = crypto.randomUUID();
    await commitDomainEvents({ type: "reminder.created", origin, payload: { reminderId: id, ...fields } });
    return (await getReminder(id)) ?? reminderFromFields(id, fields, actorOrigin(origin));
  });
}

export async function updateReminder(id: string, input: unknown, origin: DomainActor = "user"): Promise<Reminder> {
  const fields = normalizeReminderFields(input);
  assertRingable(fields);
  return serialized(async () => {
    const current = await changeable(id, origin);
    // Moving a rung one-off ahead makes it count again.
    if (isSpentReminder(current)) assertRoom(await listReminders(), origin);
    await commitDomainEvents({ type: "reminder.updated", origin, payload: { reminderId: id, ...fields } });
    const updated = await getReminder(id);
    if (!updated) throw notFound();
    return updated;
  });
}

export async function setReminderEnabled(id: string, enabled: boolean, origin: DomainActor = "user"): Promise<void> {
  if (typeof enabled !== "boolean") throw new AppError("reminders/invalid-input", "Invalid reminder: enabled");
  return serialized(async () => {
    const reminder = await changeable(id, origin);
    if (reminder.enabled === enabled) return;
    await commitDomainEvents({ type: "reminder.enabledSet", origin, payload: { reminderId: id, enabled } });
  });
}

export async function removeReminder(id: string, origin: DomainActor = "user"): Promise<void> {
  return serialized(async () => {
    await changeable(id, origin);
    await commitDomainEvents({ type: "reminder.removed", origin, payload: { reminderId: id } });
  });
}

/** The read model of a just-created reminder when the store cannot be read back (browser shell). */
function reminderFromFields(id: string, fields: ReminderFields, origin: EventOrigin): Reminder {
  const at = new Date().toISOString();
  return { id, ...fields, enabled: true, origin, createdAt: at, updatedAt: at };
}

export type RemindersDomain = {
  queries: {
    /** Every reminder, oldest first, each with when it next rings on this device. */
    list(): Promise<Reminder[]>;
    get(id: string): Promise<Reminder | null>;
  };
  commands: {
    create(input: ReminderFields): Promise<Reminder>;
    update(id: string, input: ReminderFields): Promise<Reminder>;
    setEnabled(id: string, enabled: boolean): Promise<void>;
    remove(id: string): Promise<void>;
  };
  events: {
    /** A request to re-read, after any reminder change or a book merge/removal that relinks one. */
    observeInvalidation(handler: (event: ProjectionInvalidation) => unknown): () => void;
  };
};

/** The reminders domain as `origin` sees it. Reads are the same for every
 * actor; who may change which reminder is decided by the commands above. */
export function createRemindersDomain(origin: DomainActor, lifetime?: AbortSignal): RemindersDomain {
  const live = () => lifetime?.throwIfAborted();
  return {
    queries: {
      list: async () => {
        live();
        return listReminders();
      },
      get: async (id) => {
        live();
        return getReminder(String(id));
      },
    },
    commands: {
      create: async (input) => {
        live();
        return createReminder(input, origin);
      },
      update: async (id, input) => {
        live();
        return updateReminder(String(id), input, origin);
      },
      setEnabled: async (id, enabled) => {
        live();
        return setReminderEnabled(String(id), enabled, origin);
      },
      remove: async (id) => {
        live();
        return removeReminder(String(id), origin);
      },
    },
    events: {
      observeInvalidation: (handler) => observeReminderInvalidation(handler, lifetime, origin),
    },
  };
}
