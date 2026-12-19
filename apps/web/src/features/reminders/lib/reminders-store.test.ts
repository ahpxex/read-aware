import { expect, spyOn, test } from "bun:test";
import { JSDOM } from "jsdom";
import * as reminders from "../../../domain/reminders";
import { reminderDelivery, type AlarmPermission } from "../../../platform/reminder-delivery";
import { remindersStore } from "./reminders-store";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// A permission granted in system settings commits nothing, and a resumed
// mobile webview fires no window focus: becoming visible again is the cue.
test("the reminders and their permissions are read again when the app becomes visible, until unsubscribed", async () => {
  const dom = new JSDOM("<!doctype html>", { url: "http://localhost" });
  const globals = { window: dom.window, document: dom.window.document };
  const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  let visibility: DocumentVisibilityState = "visible";
  Object.defineProperty(dom.window.document, "visibilityState", { configurable: true, get: () => visibility });
  let alarms: AlarmPermission = "prompt";
  const spies = [
    spyOn(reminders, "listReminders").mockResolvedValue([]),
    spyOn(reminderDelivery, "missed").mockResolvedValue([]),
    spyOn(reminderDelivery, "permission").mockResolvedValue("granted"),
    spyOn(reminderDelivery, "alarmPermission").mockImplementation(async () => alarms),
  ];
  const [list, , , alarmPermission] = spies;
  const becomes = async (state: DocumentVisibilityState) => {
    visibility = state;
    dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange"));
    await settle();
  };
  try {
    const unsubscribe = remindersStore.subscribe(() => {});
    await settle();
    expect(remindersStore.snapshot()).toMatchObject({ status: "ready", alarmPermission: "prompt" });
    const reads = list.mock.calls.length;
    const permissionReads = alarmPermission.mock.calls.length;
    expect(reads).toBeGreaterThan(0);

    // The reader leaves for system settings and allows alarms there.
    await becomes("hidden");
    alarms = "granted";
    expect(list.mock.calls).toHaveLength(reads);
    await becomes("visible");
    expect(list.mock.calls).toHaveLength(reads + 1);
    expect(alarmPermission.mock.calls).toHaveLength(permissionReads + 1);
    expect(remindersStore.snapshot()).toMatchObject({ status: "ready", alarmPermission: "granted" });

    unsubscribe();
    await becomes("hidden");
    await becomes("visible");
    expect(list.mock.calls).toHaveLength(reads + 1);
  } finally {
    for (const spy of spies) spy.mockRestore();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    dom.window.close();
  }
});
