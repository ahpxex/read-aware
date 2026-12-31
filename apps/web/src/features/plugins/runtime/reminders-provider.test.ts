import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "jotai";
import type { PluginPermission } from "@read-aware/core";
import type { DomainActor } from "@/platform/domain-actor";
import { REMINDERS_PROVIDER_KEY, reminderDelivery } from "@/platform/reminder-delivery";
import { installedPluginsAtom } from "../state/installed-plugins";
import type { InstalledPlugin } from "../lib/plugin-types";
import { publishRemindersProvider, remindersProvided } from "./reminders-provider";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";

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
  let native: NativeShell;
  afterEach(() => native.restore());

  test("writes the shell's key only when the stored value differs", async () => {
    // The provider key is device-local: it is written on its own, never with an event.
    native = installNativeShell().answer("set_kv", null);
    const writes = () => native.callsTo("set_kv").map((args: any) => [args.key, args.value] as [string, string]);
    const settle = async () => {
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    };
    const ours = () =>
      writes()
        .filter(([key]) => key === REMINDERS_PROVIDER_KEY)
        .map(([, value]) => value);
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
