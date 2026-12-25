/**
 * The desktop alarm as the app runs it: the ringer over the shell's ringing
 * alarms (`reminders_ringing`), its Stop and Snooze (`reminders_alarm_stop`,
 * `reminders_snooze`) and the shell's `reminder-alarm` event, with only the
 * native side answered. The chime is Web Audio's; a stand-in context counts
 * the times it starts.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import type { RingingAlarm } from "@/platform/reminder-delivery";
import { AlarmRinger } from "./AlarmRinger";

/** Web Audio as far as the chime uses it: each `start` is one chime beginning to sound. */
class ChimeContext {
  static starts = 0;
  static stops = 0;
  sampleRate = 8_000;
  destination = {};
  createBuffer(_channels: number, length: number) {
    const samples = new Float32Array(length);
    return { getChannelData: () => samples };
  }
  createBufferSource() {
    return {
      buffer: null,
      loop: false,
      connect() {},
      disconnect() {},
      start: () => {
        ChimeContext.starts++;
      },
      stop: () => {
        ChimeContext.stops++;
      },
    };
  }
  resume = async () => undefined;
  close = async () => undefined;
}

let app: AppDom;
let saved: PropertyDescriptor | undefined;
beforeEach(async () => {
  app = await installAppDom();
  saved = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  Object.defineProperty(globalThis, "AudioContext", { configurable: true, writable: true, value: ChimeContext });
  ChimeContext.starts = 0;
  ChimeContext.stops = 0;
});
afterEach(async () => {
  await app.cleanup();
  if (saved) Object.defineProperty(globalThis, "AudioContext", saved);
  else Reflect.deleteProperty(globalThis, "AudioContext");
});

const alarm = (reminderId: string, title: string, at: string): RingingAlarm => ({ reminderId, title, at });
const tea = alarm("r-tea", "Steep the tea", "2026-12-21T07:00:00.000Z");
const chapter = alarm("r-chapter", "Read chapter 4", "2026-12-21T07:05:00.000Z");

test("an alarm that rings while the last Stop is still being read back is not hidden by that read", async () => {
  let ringing = [tea];
  app.native.answer("reminders_ringing", () => ringing);
  app.native.answer("reminders_alarm_stop", () => {
    ringing = [];
    return null;
  });
  await app.render(<AlarmRinger />);
  await app.screen.findByRole("dialog", { name: "Steep the tea" });

  // The read after Stop is slow; meanwhile the next alarm rings and is read first.
  const afterStop = Promise.withResolvers<RingingAlarm[]>();
  app.native.answer("reminders_ringing", () => afterStop.promise);
  await app.user.click(app.screen.getByRole("button", { name: "Stop" }));
  ringing = [chapter];
  app.native.answer("reminders_ringing", () => ringing);
  await app.emit("reminder-alarm", chapter);
  await app.screen.findByRole("dialog", { name: "Read chapter 4" });

  afterStop.resolve([]);
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(app.screen.getByRole("dialog", { name: "Read chapter 4" })).toBeDefined();
});

test("a second alarm that rings while the first still rings is heard", async () => {
  let ringing = [tea];
  app.native.answer("reminders_ringing", () => ringing);
  await app.render(<AlarmRinger />);
  await app.screen.findByRole("dialog", { name: "Steep the tea" });
  await eventually(() => expect(ChimeContext.starts).toBe(1));

  ringing = [tea, chapter];
  await app.emit("reminder-alarm", chapter);

  // The first chime may have fallen silent by now; the new alarm chimes afresh.
  await eventually(() => expect(ChimeContext.starts).toBe(2));
  expect(app.screen.getByRole("dialog", { name: "Steep the tea" })).toBeDefined();
});

test("stopping one of two ringing alarms does not chime the other again", async () => {
  let ringing = [tea, chapter];
  app.native.answer("reminders_ringing", () => ringing);
  app.native.answer("reminders_alarm_stop", () => {
    ringing = [chapter];
    return null;
  });
  await app.render(<AlarmRinger />);
  await app.screen.findByRole("dialog", { name: "Steep the tea" });
  await eventually(() => expect(ChimeContext.starts).toBe(1));

  await app.user.click(app.screen.getByRole("button", { name: "Stop" }));
  await app.screen.findByRole("dialog", { name: "Read chapter 4" });

  expect(ChimeContext.starts).toBe(1);
});

test("a snooze the shell refuses says why in the app's words and keeps the alarm ringing", async () => {
  app.native.answer("reminders_ringing", [tea]);
  app.native.fail("reminders_snooze", "reminders/not-found", "Reminder not found");
  await app.render(<AlarmRinger />);
  await app.screen.findByRole("dialog", { name: "Steep the tea" });

  await app.user.click(app.screen.getByRole("button", { name: "Snooze 10 min" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("This reminder no longer exists.");
  expect(toast.textContent).not.toContain("Reminder not found");
  expect(app.screen.getByRole("dialog", { name: "Steep the tea" })).toBeDefined();
  expect(app.native.callsTo("reminders_snooze")).toEqual([{ reminderId: "r-tea", minutes: 10 }]);
  expect(ChimeContext.stops).toBe(0);
});
