/**
 * The reminders the UI shows, read through one subscription
 * (`useSyncExternalStore`): the synced list with each `nextAt`, and what this
 * device missed. Re-read when reminders change, when the window regains focus
 * (the shell may have rung or recorded a miss meanwhile), and once the
 * earliest `nextAt` passes, so "next" never shows a moment already gone.
 */
import type { Reminder } from "@read-aware/core";
import { listReminders, observeReminderInvalidation } from "../../../domain/reminders";
import {
  reminderDelivery,
  type AlarmPermission,
  type MissedReminder,
  type NotificationPermission,
} from "../../../platform/reminder-delivery";
import { createLogger } from "../../../platform/logger";

const log = createLogger("reminders");

type RemindersData = {
  reminders: Reminder[];
  missed: MissedReminder[];
  /** Whether this device may show notifications; null until read. */
  permission: NotificationPermission | null;
  /** Whether alarm reminders ring as real alarms here; null until read. */
  alarmPermission: AlarmPermission | null;
};

export type RemindersSnapshot =
  | ({ status: "loading" } & RemindersData)
  | ({ status: "ready" } & RemindersData)
  | ({ status: "failed"; error: unknown } & RemindersData);

const EMPTY: RemindersSnapshot = {
  status: "loading",
  reminders: [],
  missed: [],
  permission: null,
  alarmPermission: null,
};
let snapshot: RemindersSnapshot = EMPTY;
const listeners = new Set<() => void>();
let teardown: (() => void) | null = null;
let request = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

function publish(next: RemindersSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function scheduleAfterNext(reminders: Reminder[]): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const next = reminders
    .map((reminder) => (reminder.nextAt ? Date.parse(reminder.nextAt) : Number.NaN))
    .filter(Number.isFinite)
    .sort((a, b) => a - b)[0];
  if (next === undefined) return;
  // A timer cannot wait longer than ~24.8 days; a later one re-arms on its next read.
  const wait = Math.min(Math.max(next - Date.now() + 1000, 1000), 2 ** 31 - 1);
  timer = setTimeout(() => void refreshReminders(), wait);
}

export async function refreshReminders(): Promise<void> {
  const current = ++request;
  try {
    const [reminders, missed, permission, alarmPermission] = await Promise.all([
      listReminders(),
      reminderDelivery.missed(),
      // Unknown permissions hide their rows; they must not hide the reminders.
      reminderDelivery.permission().catch((error: unknown) => {
        log.warn("Reading the notification permission failed", error);
        return null;
      }),
      reminderDelivery.alarmPermission().catch((error: unknown) => {
        log.warn("Reading the alarm permission failed", error);
        return null;
      }),
    ]);
    if (current !== request) return;
    publish({ status: "ready", reminders, missed, permission, alarmPermission });
    scheduleAfterNext(reminders);
  } catch (error) {
    if (current !== request) return;
    log.error("Reading reminders failed", error);
    const { reminders, missed, permission, alarmPermission } = snapshot;
    publish({ status: "failed", reminders, missed, permission, alarmPermission, error });
  }
}

function start(): () => void {
  const stopObserving = observeReminderInvalidation(() => refreshReminders());
  void refreshReminders();
  // Permissions change in system settings without a commit: re-read when the
  // app comes back. A desktop window regains focus; a mobile webview fires no
  // focus on resume, only becomes visible again.
  const onFocus = () => void refreshReminders();
  const onVisible = () => {
    if (document.visibilityState === "visible") void refreshReminders();
  };
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    stopObserving();
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisible);
    if (timer) clearTimeout(timer);
    timer = null;
    request++;
  };
}

export const remindersStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    if (listeners.size === 1) teardown = start();
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        teardown?.();
        teardown = null;
        snapshot = EMPTY;
      }
    };
  },
  snapshot: (): RemindersSnapshot => snapshot,
};
