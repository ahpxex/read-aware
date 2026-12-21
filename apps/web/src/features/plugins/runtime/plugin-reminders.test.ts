import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PluginPermission, Reminder } from "@read-aware/core";
import type { PluginBookAccess } from "../lib/plugin-types";
import { buildPluginContext } from "./plugin-context";

/** The reminders projection behind a faked native store: `reminder.*` events apply to it. */
let rows: Reminder[] = [];
/** This device's delivery state behind the faked shell. */
let missed: { reminderId: string; title: string; bookId?: string; at: string }[] = [];
let notify: "granted" | "denied" | "prompt" = "prompt";
let alarms: "granted" | "denied" | "prompt" | "unsupported" = "prompt";
const native: { command: string; args: any }[] = [];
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
  missed = [];
  notify = "prompt";
  alarms = "prompt";
  native.length = 0;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke: async (command: string, args: any) => {
          native.push({ command, args });
          if (command === "reminders_missed") return structuredClone(missed);
          if (command === "reminders_missed_clear") {
            missed = [];
            return undefined;
          }
          if (command === "reminders_permission") {
            if (args.request) notify = "granted";
            return notify;
          }
          if (command === "reminders_alarm_permission") {
            if (args.request) alarms = "granted";
            return alarms;
          }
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

  test("concurrent creates cannot slip past the limit", async () => {
    const runtime = plugin(["reminders:write"]);
    const results = await Promise.allSettled(
      Array.from({ length: 24 }, (_, i) =>
        runtime.context.domains.reminders!.commands!.create({ title: `n${i}`, schedule: later(), alarm: false }),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(16);
    expect(rows).toHaveLength(16);
    runtime.lifecycle.stop();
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

  test("under a book grant, invalidations fire only when the granted book's reminders changed", async () => {
    const { createReminder, removeReminder } = await import("@/domain/reminders");
    const runtime = plugin(["reminders:read"], { mode: "book", bookId: "granted" });
    const seen: number[] = [];
    const observer = runtime.context.domains.reminders!.events.observeInvalidation((event) => {
      seen.push(event.revision);
    });
    const settle = async () => {
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    };
    await settle();
    // Activity elsewhere stays invisible.
    const elsewhere = await createReminder({ title: "other", schedule: later(), alarm: false, bookId: "other" });
    await createReminder({ title: "no book", schedule: later(), alarm: false });
    await removeReminder(elsewhere.id);
    await settle();
    expect(seen).toEqual([]);
    // A change to the granted book's reminders is announced once.
    await createReminder({ title: "mine", schedule: later(), alarm: false, bookId: "granted" });
    await settle();
    expect(seen).toEqual([1]);
    observer.dispose();
    runtime.lifecycle.stop();
  });

  test("a reminder manager changes any reminder, as the reader by default or as the Agent", async () => {
    rows = [
      { ...userReminder("agent-set"), origin: "agent" },
      { ...userReminder("other-plugin"), origin: "plugin:x" },
    ];
    const runtime = plugin(["reminders:write", "reminders:manage"], undefined, "reminders");
    const reminders = runtime.context.domains.reminders!;
    const asReader = await reminders.commands!.create({ title: "Read on", schedule: later(), alarm: false });
    expect(asReader.origin).toBe("user");
    const asAgent = await reminders.commands!.create(
      { title: "Agent's", schedule: later(), alarm: true },
      { as: "agent" },
    );
    expect(asAgent.origin).toBe("agent");
    // Nothing it does shows as the plugin's own.
    expect(rows.some((row) => row.origin.startsWith("plugin:reminders"))).toBe(false);

    await reminders.commands!.update("agent-set", { title: "Renamed", schedule: later(), alarm: false });
    await reminders.commands!.setEnabled("other-plugin", false, { as: "reader" });
    await reminders.commands!.remove(asReader.id, { as: "agent" });
    expect(rows.find((row) => row.id === "agent-set")?.title).toBe("Renamed");
    expect(rows.find((row) => row.id === "other-plugin")?.enabled).toBe(false);
    expect(rows.some((row) => row.id === asReader.id)).toBe(false);

    const invalid = { code: "reminders/invalid-input" };
    await expect(
      reminders.commands!.create({ title: "x", schedule: later(), alarm: false }, { as: "plugin" } as never),
    ).rejects.toMatchObject(invalid);
    await expect(reminders.commands!.remove("agent-set", { as: "agent", by: "me" } as never)).rejects.toMatchObject(
      invalid,
    );
    // Validation still applies.
    await expect(
      reminders.commands!.create({
        title: "gone",
        schedule: { kind: "once", at: new Date(Date.now() - 60_000).toISOString() },
        alarm: false,
      }),
    ).rejects.toMatchObject({ code: "reminders/in-the-past" });
    await expect(reminders.commands!.remove("missing")).rejects.toMatchObject({ code: "reminders/not-found" });
    runtime.lifecycle.stop();
    expect(() => reminders.commands!.remove("agent-set")).toThrow();
  });

  test("a reminder manager has no share of its own, only the app's limit", async () => {
    const runtime = plugin(["reminders:write", "reminders:manage"]);
    const reminders = runtime.context.domains.reminders!;
    for (let i = 0; i < 64; i++)
      await reminders.commands!.create(
        { title: `n${i}`, schedule: later(), alarm: false },
        i % 2 ? { as: "agent" } : {},
      );
    expect(rows).toHaveLength(64);
    await expect(
      reminders.commands!.create({ title: "one more", schedule: later(), alarm: false }),
    ).rejects.toMatchObject({ code: "reminders/limit" });
    runtime.lifecycle.stop();
  });

  test("without reminders:manage a plugin cannot name whose act a write is", async () => {
    rows = [userReminder("readers")];
    const runtime = plugin(["reminders:write"]);
    const reminders = runtime.context.domains.reminders!;
    const invalid = { code: "reminders/invalid-input" };
    await expect(
      reminders.commands!.create({ title: "x", schedule: later(), alarm: false }, { as: "reader" }),
    ).rejects.toMatchObject(invalid);
    await expect(reminders.commands!.remove("readers", { as: "agent" })).rejects.toMatchObject(invalid);
    await expect(reminders.commands!.remove("readers")).rejects.toMatchObject({ code: "reminders/not-owner" });
    // Options naming no one change nothing.
    const own = await reminders.commands!.create({ title: "x", schedule: later(), alarm: false }, {});
    expect(own.origin).toBe("plugin:demo");
    expect(rows.map((row) => row.id)).toEqual(["readers", own.id]);
    runtime.lifecycle.stop();
  });

  test("under a book grant, reminders:manage widens nothing", async () => {
    rows = [userReminder("granted-user", "granted")];
    const runtime = plugin(["reminders:write", "reminders:manage"], { mode: "book", bookId: "granted" });
    const reminders = runtime.context.domains.reminders!;
    await expect(reminders.commands!.remove("granted-user")).rejects.toMatchObject({ code: "reminders/not-owner" });
    await expect(
      reminders.commands!.create({ title: "x", schedule: later(), alarm: false, bookId: "granted" }, { as: "agent" }),
    ).rejects.toMatchObject({ code: "reminders/invalid-input" });
    const own = await reminders.commands!.create({ title: "x", schedule: later(), alarm: false, bookId: "granted" });
    expect(own.origin).toBe("plugin:demo");
    runtime.lifecycle.stop();
  });
});

describe("plugin reminder delivery", () => {
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };

  test("the service needs reminders:manage", () => {
    const writer = plugin(["reminders:write", "service:notifications"]);
    expect(writer.context.services.reminderDelivery).toBeUndefined();
    const manager = plugin(["reminders:write", "reminders:manage"]);
    expect(manager.context.services.reminderDelivery?.observe).toBeFunction();
    for (const runtime of [writer, manager]) runtime.lifecycle.stop();
  });

  test("its methods reach this device's delivery, asking only while the OS still can", async () => {
    missed = [{ reminderId: "r1", title: "Read", bookId: "b1", at: "2030-01-01T09:00:00.000Z" }];
    const runtime = plugin(["reminders:write", "reminders:manage"]);
    const delivery = runtime.context.services.reminderDelivery!;
    expect(await delivery.permission()).toBe("prompt");
    expect(await delivery.requestPermission()).toBe("granted");
    expect(native.filter((call) => call.command === "reminders_permission" && call.args.request)).toHaveLength(1);
    // A settled answer is not asked again.
    expect(await delivery.requestPermission()).toBe("granted");
    expect(native.filter((call) => call.command === "reminders_permission" && call.args.request)).toHaveLength(1);
    expect(await delivery.alarmPermission()).toBe("prompt");
    expect(await delivery.requestAlarmPermission()).toBe("granted");
    expect(await delivery.missed()).toEqual(missed);
    await delivery.clearMissed();
    expect(await delivery.missed()).toEqual([]);
    runtime.lifecycle.stop();
    expect(() => delivery.clearMissed()).toThrow();
  });

  test("observe asks for a re-read after clearing, a reminder change or the app coming back", async () => {
    const savedDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    const win = Object.assign(new EventTarget(), (globalThis as { window: object }).window);
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    Object.defineProperty(globalThis, "window", { configurable: true, value: win });
    Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
    try {
      const runtime = plugin(["reminders:write", "reminders:manage"]);
      const delivery = runtime.context.services.reminderDelivery!;
      const seen: number[] = [];
      const leases: (string | undefined)[] = [];
      const observer = delivery.observe(async (event, source) => {
        seen.push(event.revision);
        // Each call carries a reaction lease that stays live across await, so
        // the plugin can republish its page from it.
        await settle();
        leases.push(source?.reaction?.status);
        runtime.context.withEvent(source);
      });
      await settle();
      expect(seen).toEqual([]);
      await delivery.clearMissed();
      await settle();
      expect(seen).toEqual([1]);
      await runtime.context.domains.reminders!.commands!.create({ title: "x", schedule: later(), alarm: false });
      await settle();
      expect(seen).toEqual([1, 2]);
      win.dispatchEvent(new Event("focus"));
      await settle();
      doc.visibilityState = "hidden";
      doc.dispatchEvent(new Event("visibilitychange"));
      await settle();
      expect(seen).toEqual([1, 2, 3]);
      expect(leases).toEqual(["ready", "ready", "ready"]);
      observer.dispose();
      win.dispatchEvent(new Event("focus"));
      await settle();
      expect(seen).toEqual([1, 2, 3]);

      // The activation disposes what it still observes.
      const later2 = delivery.observe(() => {
        seen.push(-1);
      });
      runtime.lifecycle.stop();
      win.dispatchEvent(new Event("focus"));
      await settle();
      expect(seen).toEqual([1, 2, 3]);
      later2.dispose();
    } finally {
      if (savedDocument) Object.defineProperty(globalThis, "document", savedDocument);
      else Reflect.deleteProperty(globalThis, "document");
    }
  });
});
