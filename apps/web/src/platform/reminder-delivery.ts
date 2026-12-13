/**
 * This device's side of reminders: what the native shell delivered, missed or
 * was opened from (apps/desktop/src-tauri/src/reminders.rs). The synced data
 * lives in domain/reminders.ts.
 */
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "./environment";
import { invoke } from "./ipc";
import { localKV } from "./local-store";
import { createLogger } from "./logger";

const log = createLogger("reminder-delivery");

/** One occurrence this device missed (it was closed or asleep). */
export type MissedReminder = { reminderId: string; title: string; bookId?: string; at: string };

/** What a tapped notification asks the app to open. */
export type OpenedReminder = { reminderId?: string; bookId?: string; missed: boolean };

/** An alarm ringing on desktop: the window rings until stopped or snoozed. The
 * shell keeps it until then, so a page that loads late still rings it. */
export type RingingAlarm = { reminderId: string; title: string; note?: string; bookId?: string; at: string };

export type NotificationPermission = "granted" | "denied" | "prompt";

/** The native event names (`reminders::ALARM_EVENT`, `OPENED_EVENT`). */
const ALARM_EVENT = "reminder-alarm";
const OPENED_EVENT = "reminder-opened";

/** The app_kv key the shell reads its own localized strings from (`reminders::SHELL_STRINGS_KEY`). */
export const SHELL_STRINGS_KEY = "device:shell-strings";

/** Strings the native shell shows by itself, in the app's language. */
export type ShellStrings = {
  /** The "missed" notification's title; its body lists the reminders' titles. */
  missedTitle: string;
  /** What joins those titles: ", " / "、". */
  listSeparator: string;
};

export const reminderDelivery = {
  async missed(): Promise<MissedReminder[]> {
    if (!isTauri()) return [];
    return invoke<MissedReminder[]>("reminders_missed");
  },
  async clearMissed(): Promise<void> {
    if (!isTauri()) return;
    await invoke("reminders_missed_clear");
  },
  /** The alarms ringing now, earliest first. */
  async ringing(): Promise<RingingAlarm[]> {
    if (!isTauri()) return [];
    return invoke<RingingAlarm[]>("reminders_ringing");
  },
  async stopAlarm(reminderId: string): Promise<void> {
    await invoke("reminders_alarm_stop", { reminderId });
  },
  /** Ring again in `minutes`, on this device only (stopping it now); resolves to when. */
  async snooze(reminderId: string, minutes: number): Promise<string> {
    return invoke<string>("reminders_snooze", { reminderId, minutes });
  },
  /** The notification the app was opened from, once. */
  async takeOpened(): Promise<OpenedReminder | null> {
    if (!isTauri()) return null;
    return (await invoke<OpenedReminder | null>("reminders_take_opened")) ?? null;
  },
  async permission(request = false): Promise<NotificationPermission> {
    if (!isTauri()) return "denied";
    return invoke<NotificationPermission>("reminders_permission", { request });
  },
  /** An alarm started ringing; read `ringing()` for all of them. */
  onAlarm(handler: () => void): () => void {
    return subscribe<RingingAlarm>(ALARM_EVENT, () => handler());
  },
  /** The reader tapped a reminder notification while the app ran. */
  onOpened(handler: () => void): () => void {
    return subscribe<OpenedReminder>(OPENED_EVENT, () => handler());
  },
  /** Hand the shell its strings in the current language. */
  publishShellStrings(strings: ShellStrings): void {
    if (!isTauri()) return;
    const value = JSON.stringify(strings);
    if (localKV.getItem(SHELL_STRINGS_KEY) === value) return;
    localKV.setItem(SHELL_STRINGS_KEY, value);
  },
};

function subscribe<T>(event: string, handler: (payload: T) => void): () => void {
  if (!isTauri()) return () => {};
  let disposed = false;
  const unlisten = listen<T>(event, (message) => handler(message.payload)).catch((error) => {
    log.warn(`Subscribing to ${event} failed`, error);
    return undefined;
  });
  return () => {
    if (disposed) return;
    disposed = true;
    void unlisten
      .then((dispose) => dispose?.())
      .catch((error) => log.warn(`Releasing the ${event} subscription failed`, error));
  };
}
