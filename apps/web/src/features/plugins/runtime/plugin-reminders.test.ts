import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PluginPermission, Reminder } from "@read-aware/core";
import type { PluginBookAccess } from "../lib/plugin-types";
import { buildPluginContext } from "./plugin-context";

/** The reminders projection behind a faked native store: `reminder.*` events apply to it. */
let rows: Reminder[] = [];
const previous = Object.getOwnPropertyDescriptor(globalThis, "window");

function apply(type: string, payload: Record<string, any>, origin: string): void {
  const at = new Date().toISOString();
  const { reminderId, ...fields } = payload;
  if (type === "reminder.created")
    rows.push({ id: reminderId, ...fields, enabled: true, origin, createdAt: at, updatedAt: at } as Reminder);
  else if (type === "reminder.updated")
    rows = rows.map((row) =>
      row.id === reminderId
        ? ({
            id: row.id,
            enabled: row.enabled,
            origin: row.origin,
            createdAt: row.createdAt,
            updatedAt: at,
            ...fields,
          } as Reminder)
        : row,
    );
  else if (type === "reminder.enabledSet")
    rows = rows.map((row) => (row.id === reminderId ? { ...row, enabled: fields.enabled } : row));
  else if (type === "reminder.removed") rows = rows.filter((row) => row.id !== reminderId);
}

beforeEach(() => {
  rows = [];
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke: async (command: string, args: any) => {
          if (command === "local_device_get")
            return { deviceId: "reminders-test", lastHlcWallMs: null, lastHlcCounter: null };
          if (command === "reminders_list") return structuredClone(rows);
          if (command === "durable_job_list") return [];
          if (command === "commit_events") {
            for (const event of args.events as { type: string; origin: string; payloadJson?: string; payload?: any }[])
              apply(event.type, event.payloadJson ? JSON.parse(event.payloadJson) : event.payload, event.origin);
            return { appended: args.events.length, applied: args.events.length };
          }
          return undefined;
        },
      },
    },
  });
});

afterEach(() => {
  if (previous) Object.defineProperty(globalThis, "window", previous);
  else Reflect.deleteProperty(globalThis, "window");
});

const later = () => ({ kind: "once" as const, at: new Date(Date.now() + 3_600_000).toISOString() });
const userReminder = (id: string, bookId?: string): Reminder => ({
  id,
  title: "Reader's own",
  schedule: later(),
  alarm: false,
  enabled: true,
  origin: "user",
  createdAt: "2030-01-01T00:00:00.000Z",
  updatedAt: "2030-01-01T00:00:00.000Z",
  ...(bookId ? { bookId } : {}),
});

function plugin(permissions: PluginPermission[], bookAccess?: PluginBookAccess, id = "demo") {
  const runtime = buildPluginContext(
    { id, name: id, version: "1.0.0", schemaVersion: 1, requires: {}, permissions },
    "1.0.0",
    [],
    bookAccess,
  );
  runtime.lifecycle.promote();
  return runtime;
}

describe("plugin reminders", () => {
  test("the domain follows its grant: none without one, no commands with read", () => {
    const none = plugin([]);
    expect(none.context.domains.reminders).toBeUndefined();
    expect(none.context.services.notifications).toBeUndefined();
    const reader = plugin(["reminders:read"]);
    expect(reader.context.domains.reminders?.queries.list).toBeFunction();
    expect(reader.context.domains.reminders?.commands).toBeUndefined();
    expect(plugin(["service:notifications"]).context.services.notifications?.send).toBeFunction();
    for (const runtime of [none, reader]) runtime.lifecycle.stop();
  });

  test("a plugin changes only its own reminders, within its share of the limit", async () => {
    rows = [userReminder("mine-not")];
    const runtime = plugin(["reminders:write"]);
    const reminders = runtime.context.domains.reminders!;
    const created = await reminders.commands!.create({ title: "Read on", schedule: later(), alarm: false });
    expect(created.origin).toBe("plugin:demo");
    expect((await reminders.queries.list()).map((row) => row.id)).toEqual(["mine-not", created.id]);
    await expect(reminders.commands!.remove("mine-not")).rejects.toMatchObject({ code: "reminders/not-owner" });
    await expect(reminders.commands!.setEnabled("mine-not", false)).rejects.toMatchObject({
      code: "reminders/not-owner",
    });
    await reminders.commands!.setEnabled(created.id, false);
    expect((await reminders.queries.get(created.id))?.enabled).toBe(false);

    for (let i = 1; i < 16; i++) await reminders.commands!.create({ title: `n${i}`, schedule: later(), alarm: false });
    await expect(
      reminders.commands!.create({ title: "one more", schedule: later(), alarm: false }),
    ).rejects.toMatchObject({ code: "reminders/limit" });
    // The reader still has room: the plugin's share is its own.
    expect(rows.filter((row) => row.origin === "user")).toHaveLength(1);
    runtime.lifecycle.stop();
    expect(() => reminders.commands!.remove(created.id)).toThrow();
  });

  test("a book grant narrows reads and writes to the granted book", async () => {
    rows = [userReminder("global"), userReminder("granted-user", "granted"), userReminder("elsewhere", "other")];
    const runtime = plugin(["reminders:write"], { mode: "book", bookId: "granted" });
    const reminders = runtime.context.domains.reminders!;
    expect((await reminders.queries.list()).map((row) => row.id)).toEqual(["granted-user"]);
    expect(await reminders.queries.get("elsewhere")).toBeNull();
    expect(await reminders.queries.get("global")).toBeNull();

    const denied = { code: "plugin/object-access-denied" };
    await expect(reminders.commands!.create({ title: "x", schedule: later(), alarm: false })).rejects.toMatchObject(
      denied,
    );
    await expect(
      reminders.commands!.create({ title: "x", schedule: later(), alarm: false, bookId: "other" }),
    ).rejects.toMatchObject(denied);
    const own = await reminders.commands!.create({ title: "x", schedule: later(), alarm: false, bookId: "granted" });
    await expect(
      reminders.commands!.update(own.id, { title: "moved", schedule: later(), alarm: false, bookId: "other" }),
    ).rejects.toMatchObject(denied);
    await expect(reminders.commands!.remove("elsewhere")).rejects.toMatchObject(denied);
    // Inside the grant, ownership still decides.
    await expect(reminders.commands!.remove("granted-user")).rejects.toMatchObject({ code: "reminders/not-owner" });
    await reminders.commands!.update(own.id, { title: "renamed", schedule: later(), alarm: true, bookId: "granted" });
    expect(rows.find((row) => row.id === own.id)?.title).toBe("renamed");
    await reminders.commands!.remove(own.id);
    expect(rows.map((row) => row.id)).toEqual(["global", "granted-user", "elsewhere"]);
    runtime.lifecycle.stop();
  });
});
