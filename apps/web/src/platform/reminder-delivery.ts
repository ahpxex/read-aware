/**
 * This device's side of reminders: what the native shell delivered, missed or
 * was opened from (apps/desktop/src-tauri/src/reminders.rs). The synced data
 * lives in domain/reminders.ts. The same shell sends the reading
 * notifications (`crates/store/src/reading_notifications.rs`), worded with
 * the copy published here.
 */
import { listen } from "@tauri-apps/api/event";
import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { appLinkScheme } from "./app-identity";
import { isTauri } from "./environment";
import { stampEventCause, type DomainActor } from "./domain-actor";
import { invoke } from "./ipc";
import { localKV } from "./local-store";
import { createLogger } from "./logger";

const log = createLogger("reminder-delivery");

/** One occurrence this device missed (it was closed or asleep). */
export type MissedReminder = { reminderId: string; title: string; bookId?: string; at: string };

/** Where a tapped reading notification leads: the statistics, its book, or the shelf. */
export type ReadingTarget = "stats" | "book" | "shelf";

/** What a tapped notification asks the app to open: a reminder's, the missed
 * summary (`missed`), a reading notification's (`reading`), or one a plugin
 * posted (`pluginId`). */
export type OpenedNotification = {
  reminderId?: string;
  pluginId?: string;
  bookId?: string;
  missed: boolean;
  reading?: ReadingTarget;
};

/** A notification a plugin posts now; the host has checked its permission, grant and rate. */
export type PluginNotificationRequest = { pluginId: string; title: string; body?: string; bookId?: string };

/** `not-permitted`: this device does not allow the app's notifications. */
export type PluginNotificationStatus = "sent" | "not-permitted";

/** An alarm ringing on desktop: the window rings until stopped or snoozed. The
 * shell keeps it until then, so a page that loads late still rings it. */
export type RingingAlarm = { reminderId: string; title: string; note?: string; bookId?: string; at: string };

export type NotificationPermission = "granted" | "denied" | "prompt";

/** Whether alarm reminders ring as real alarms here (Android's exact alarms,
 * iOS 26's AlarmKit); `unsupported` where they ring otherwise (desktop rings
 * them in its window, older iOS as notifications). */
export type AlarmPermission = NotificationPermission | "unsupported";

/** The native event names (`reminders::ALARM_EVENT`, `OPENED_EVENT`). */
const ALARM_EVENT = "reminder-alarm";
const OPENED_EVENT = "reminder-opened";

/** The app_kv key the shell reads its own localized strings from (`reminders::SHELL_STRINGS_KEY`). */
export const SHELL_STRINGS_KEY = "device:shell-strings";

/** The app_kv key the shell reads whether reminders are provided on this
 * device (`desktop_preferences::REMINDERS_PROVIDER_KEY`): "true" or "false",
 * absent reads as provided. Without a provider the device rings no reminders
 * and sends no reading notifications. */
export const REMINDERS_PROVIDER_KEY = "device:reminders-provider";

/** Who hears that this device's missed reminders were cleared, with the
 * clearing's causal source. */
const missedClearedListeners = new Set<(source: object) => void>();

/** Strings the native shell shows by itself, in the app's language. */
export type ShellStrings = {
  /** The "missed" notification's title; its body lists the reminders' titles. */
  missedTitle: string;
  /** What joins those titles: ", " / "、". */
  listSeparator: string;
  /** The background-mode tray / menu-bar menu (desktop). */
  trayOpen: string;
  trayQuit: string;
  /** A ringing alarm's buttons where the OS shows it (mobile). */
  alarmStop: string;
  alarmSnooze: string;
  /** How long that snooze waits; the label says so. */
  alarmSnoozeMinutes: number;
  /** Android's notification channel the alarms ring on, as its settings list it. */
  alarmChannel: string;
  /** Android's notification channel plain reminders ring on. */
  reminderChannel: string;
  /** The reading notifications' copy (`reading_notifications::ReadingStrings`). */
  reading: ReadingStrings;
};

/**
 * The reading notifications' copy in the app's language. Each sentence is
 * whole, with its own punctuation; the shell fills `{book}`, `{duration}`,
 * `{percent}` and `{n}`.
 */
export type ReadingStrings = {
  /** Android's notification channel they come on. */
  channel: string;
  /** A number of minutes / hours / a percentage, `{n}`, in forms that do not
   * change with the number. */
  minutes: string;
  hours: string;
  /** Hours then minutes, `{hours}` and `{minutes}`, joined as the language
   * joins units: "1 hr 5 min", "1小时5分钟". */
  hoursMinutes: string;
  percent: string;
  /** What follows one sentence before the next: " ", or nothing in CJK. */
  sentenceSeparator: string;
  dailyTitle: string;
  progressFinished: string;
  progressStarted: string;
  progressAt: string;
  dailyAlso: string;
  dailyAlsoMore: string;
  weeklyTitle: string;
  /** Days with reading out of the seven, indexed by that count − 1. */
  weeklyDays: string[];
  weeklyTop: string;
  idleTitle: string;
  idleInvite: string;
  idleNextTitle: string;
  idlePickNew: string;
  idleLaterTitle: string;
  idleLaterInvite: string;
  idleShelf: string;
};

export const reminderDelivery = {
  async missed(): Promise<MissedReminder[]> {
    if (!isTauri()) return [];
    return invoke<MissedReminder[]>("reminders_missed");
  },
  /** `actor`: who cleared them, so observers reacting to it trace back to that act. */
  async clearMissed(actor?: DomainActor): Promise<void> {
    if (!isTauri()) return;
    await invoke("reminders_missed_clear");
    const source = stampEventCause({}, actor);
    for (const listener of missedClearedListeners) {
      try {
        listener(source);
      } catch (error) {
        log.warn("A missed-reminders listener failed", error);
      }
    }
  },
  /** `clearMissed` emptied what `missed()` returns; `source` carries its cause. */
  onMissedCleared(handler: (source: object) => void): () => void {
    const listener = (source: object) => handler(source);
    missedClearedListeners.add(listener);
    return () => {
      missedClearedListeners.delete(listener);
    };
  },
  /** The app came back to the foreground, where a permission changed in system
   * settings meanwhile first shows: a desktop window regained focus, or a
   * mobile webview (which fires no focus on resume) became visible again. */
  onReturned(handler: () => void): () => void {
    if (typeof window === "undefined" || typeof document === "undefined") return () => {};
    const onFocus = () => handler();
    const onVisible = () => {
      if (document.visibilityState === "visible") handler();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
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
  async takeOpened(): Promise<OpenedNotification | null> {
    if (!isTauri()) return null;
    return (await invoke<OpenedNotification | null>("reminders_take_opened")) ?? null;
  },
  /** Post a plugin's notification now. Never asks for the permission itself. */
  async send(notification: PluginNotificationRequest): Promise<PluginNotificationStatus> {
    if (!isTauri()) return "not-permitted";
    return invoke<PluginNotificationStatus>("notifications_send", { notification });
  },
  async permission(request = false): Promise<NotificationPermission> {
    if (!isTauri()) return "denied";
    return invoke<NotificationPermission>("reminders_permission", { request });
  },
  /** Asks for the permission to notify only while the OS still can
   * (`prompt`), so a settled answer is never asked again; resolves to the
   * permission after asking. */
  async requestPermission(): Promise<NotificationPermission> {
    const current = await reminderDelivery.permission();
    return current === "prompt" ? reminderDelivery.permission(true) : current;
  },
  /** With `request`, asks the reader: iOS shows its prompt, Android opens the
   * screen where they allow alarms (the answer arrives when the app resumes). */
  async alarmPermission(request = false): Promise<AlarmPermission> {
    if (!isTauri()) return "unsupported";
    return invoke<AlarmPermission>("reminders_alarm_permission", { request });
  },
  /** `alarmPermission(true)` unless alarms are already allowed or ring otherwise
   * here. A denial can still be lifted: Android's screen is where it is. */
  async requestAlarmPermission(): Promise<AlarmPermission> {
    const current = await reminderDelivery.alarmPermission();
    return current === "granted" || current === "unsupported" ? current : reminderDelivery.alarmPermission(true);
  },
  /** The reader opened the app from a ringing Android alarm or an Android
   * reading notification: its app link, with the startup link drained after
   * subscribing. At least once. */
  async onOpenedLink(handler: (opened: OpenedNotification) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    const deliver = (urls: readonly string[] | null | undefined) => {
      for (const url of urls ?? []) {
        const opened = parseReminderLink(url) ?? parseReadingLink(url);
        if (opened) handler(opened);
      }
    };
    const unlisten = await onOpenUrl(deliver);
    deliver(await getCurrent());
    return unlisten;
  },
  /** An alarm started ringing; read `ringing()` for all of them. */
  onAlarm(handler: () => void): () => void {
    return subscribe<RingingAlarm>(ALARM_EVENT, () => handler());
  },
  /** The reader tapped one of the app's notifications while it ran. */
  onOpened(handler: () => void): () => void {
    return subscribe<OpenedNotification>(OPENED_EVENT, () => handler());
  },
  /** Hand the shell its strings in the current language. */
  publishShellStrings(strings: ShellStrings): void {
    if (!isTauri()) return;
    const value = JSON.stringify(strings);
    if (localKV.getItem(SHELL_STRINGS_KEY) === value) return;
    localKV.setItemAfterBackup(SHELL_STRINGS_KEY, value);
  },
  /** Tell the shell whether a plugin provides reminders on this device
   * (`REMINDERS_PROVIDER_KEY`). Writes only a change to the stored value. */
  publishRemindersProvided(provided: boolean, actor: DomainActor | null = null): void {
    if (!isTauri()) return;
    const value = String(provided);
    if (localKV.getItem(REMINDERS_PROVIDER_KEY) === value) return;
    localKV.setItemAfterBackup(REMINDERS_PROVIDER_KEY, value, actor);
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

/** The app link `url` names on `host`, as a path; null for any other link. */
function appLinkPath(url: string, host: string): { path: string; params: URLSearchParams } | null {
  let parsed: URL;
  let path: string;
  try {
    parsed = new URL(url.trim());
    path = decodeURIComponent(parsed.pathname.replace(/^\/+|\/+$/g, ""));
  } catch {
    // Not a URL, or a malformed escape: not one of ours.
    return null;
  }
  if (parsed.protocol !== `${appLinkScheme()}:` || parsed.hostname !== host) return null;
  return { path, params: parsed.searchParams };
}

/** `readaware://reading/stats`, `…/shelf` or `…/book/<bookId>`, the link an
 * Android reading notification opens (`ReadingNotifications.kt`, written by
 * `reminder_delivery::reading_link`); null for any other link. */
export function parseReadingLink(url: string): OpenedNotification | null {
  const link = appLinkPath(url, "reading");
  if (!link) return null;
  if (link.path === "stats" || link.path === "shelf") return { reading: link.path, missed: false };
  const book = /^book\/(.+)$/su.exec(link.path)?.[1];
  return book ? { reading: "book", bookId: book, missed: false } : null;
}

/** `readaware://reminder/<id>?book=<bookId>`, the link a ringing Android
 * alarm opens (`ReminderAlarms.kt`); null for any other link. */
export function parseReminderLink(url: string): OpenedNotification | null {
  const link = appLinkPath(url, "reminder");
  if (!link || !link.path || link.path.includes("/")) return null;
  const bookId = link.params.get("book");
  return { reminderId: link.path, ...(bookId ? { bookId } : {}), missed: false };
}
