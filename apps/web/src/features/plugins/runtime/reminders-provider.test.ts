import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "jotai";
import type { PluginPermission } from "@read-aware/core";
import type { DomainActor } from "@/platform/domain-actor";
import { REMINDERS_PROVIDER_KEY, reminderDelivery } from "@/platform/reminder-delivery";
import { installedPluginsAtom } from "../state/plugin-store";
import type { InstalledPlugin } from "../lib/plugin-types";
import { publishRemindersProvider, remindersProvided } from "./reminders-provider";

function installed(id: string, permissions: PluginPermission[], patch: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    manifest: { id, name: id, version: "1.0.0", schemaVersion: 1, requires: {}, permissions },
    enabled: true,
    ...patch,
  };
}

const manager = (patch: Partial<InstalledPlugin> = {}) =>
  installed("any-name", ["reminders:read", "reminders:write", "reminders:manage"], patch);

describe("reminders provider", () => {
  test("provided by an enabled, healthy plugin holding reminders:manage, whatever its id", () => {
    expect(remindersProvided([])).toBe(false);
    expect(remindersProvided([installed("reminders", ["reminders:write", "service:notifications"])])).toBe(false);
    expect(remindersProvided([manager()])).toBe(true);
    expect(remindersProvided([manager({ enabled: false })])).toBe(false);
    expect(remindersProvided([manager({ error: new Error("activation failed") })])).toBe(false);
    expect(remindersProvided([manager({ enabled: false }), manager()])).toBe(true);
  });

  test("publishes at start and then only a changed answer", () => {
    const store = createStore();
    store.set(installedPluginsAtom, [manager()]);
    const published: boolean[] = [];
    const actors: DomainActor[] = [];
    const stop = publishRemindersProvider(store, (provided, actor) => {
      published.push(provided);
      actors.push(actor);
    });
    expect(published).toEqual([true]);
    // Another plugin's change leaves the answer as it was.
    store.set(installedPluginsAtom, [manager(), installed("other", ["library:read"])]);
    expect(published).toEqual([true]);
    store.set(installedPluginsAtom, [manager({ enabled: false })]);
    store.set(installedPluginsAtom, [manager({ enabled: false }), installed("other", [])]);
    expect(published).toEqual([true, false]);
    store.set(installedPluginsAtom, [manager()]);
    expect(published).toEqual([true, false, true]);
    expect(actors.every((actor) => actor !== undefined)).toBe(true);
    stop();
    store.set(installedPluginsAtom, []);
    expect(published).toEqual([true, false, true]);
  });
});

describe("publishRemindersProvided", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  afterEach(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });

  test("writes the shell's key only when the stored value differs", async () => {
    const writes: Array<[string, string]> = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        __TAURI_INTERNALS__: {
          invoke: async (command: string, args: any) => {
            if (command === "local_device_get")
              return { deviceId: "provider-test", lastHlcWallMs: null, lastHlcCounter: null };
            if (command === "set_kv") writes.push([args.key, args.value]);
            if (command === "set_kv_batch")
              for (const [key, value] of args.entries as Array<[string, string]>) writes.push([key, value]);
            return undefined;
          },
        },
      },
    });
    const settle = async () => {
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    };
    const ours = () => writes.filter(([key]) => key === REMINDERS_PROVIDER_KEY).map(([, value]) => value);
    reminderDelivery.publishRemindersProvided(false);
    await settle();
    reminderDelivery.publishRemindersProvided(false);
    await settle();
    reminderDelivery.publishRemindersProvided(true);
    await settle();
    reminderDelivery.publishRemindersProvided(true);
    await settle();
    expect(ours()).toEqual(["false", "true"]);
  });
});
