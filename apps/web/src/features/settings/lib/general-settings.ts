import { localKV } from "@/platform/local-store";
import { isAppLocale, type AppLocale } from "@/i18n/config";
import { isTimeOfDay } from "@read-aware/core";

export const GENERAL_SETTINGS_KEY = "read-aware-general-settings";
const STORAGE_KEY = GENERAL_SETTINGS_KEY;

/** What the app shows on launch. */
export type StartView = "shelf" | "resume";
/**
 * Interface language. `null` means "not yet chosen" — the boot sequence then
 * auto-detects from the OS/browser (see `detectInitialLocale`). A concrete
 * value is stored once the user picks one in Settings.
 */
export type AppLanguage = AppLocale | null;

export type GeneralSettings = {
  startView: StartView;
  language: AppLanguage;
  /**
   * Offer (ask, never auto-send) a diagnostics report after a crash.
   * Fresh field name on purpose: the retired `crashReports` toggle was wired
   * to nothing, so its persisted value carries no user intent and is ignored.
   */
  crashPrompt: boolean;
  /** Desktop-shell preferences — persisted here, applied by the Tauri shell. */
  launchAtStartup: boolean;
  fileAssociations: boolean;
  autoUpdate: boolean;
  /** Show the post-upgrade "what's new" dialog once per version change. */
  whatsNewDialog: boolean;
  /** This device rings reminders (the native shell reads it). */
  receiveReminders: boolean;
  /** Desktop: closing the window hides it and keeps ReadAware in the menu bar / tray (the native shell reads it). */
  keepRunningInBackground: boolean;
  /**
   * Reading notifications on this device, which the native shell sends
   * (`crates/store/src/reading_notifications.rs`): the switch for all of
   * them, each kind, and the local `HH:MM` they come at.
   */
  readingNotifications: boolean;
  readingDailySummary: boolean;
  readingWeeklyReview: boolean;
  readingIdleNudge: boolean;
  readingNotificationTime: string;
};

export const DEFAULT_GENERAL_SETTINGS: GeneralSettings = {
  startView: "shelf",
  language: null,
  crashPrompt: true,
  launchAtStartup: false,
  fileAssociations: true,
  autoUpdate: true,
  whatsNewDialog: true,
  receiveReminders: true,
  keepRunningInBackground: false,
  readingNotifications: true,
  readingDailySummary: true,
  readingWeeklyReview: true,
  readingIdleNudge: true,
  readingNotificationTime: "21:00",
};

type ToggleSetting = {
  [Key in keyof GeneralSettings]: GeneralSettings[Key] extends boolean ? Key : never;
}[keyof GeneralSettings];

export function getGeneralSettings(): GeneralSettings {
  try {
    const raw = localKV.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_GENERAL_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<Record<keyof GeneralSettings, unknown>>;
    // A switch is only what was stored as one: the native shell reads this
    // record too, and takes anything else as the default.
    const toggle = (key: ToggleSetting): boolean => {
      const value = parsed[key];
      return typeof value === "boolean" ? value : DEFAULT_GENERAL_SETTINGS[key];
    };
    return {
      startView:
        parsed.startView === "shelf" || parsed.startView === "resume"
          ? parsed.startView
          : DEFAULT_GENERAL_SETTINGS.startView,
      language:
        typeof parsed.language === "string" && isAppLocale(parsed.language)
          ? parsed.language
          : DEFAULT_GENERAL_SETTINGS.language,
      crashPrompt: toggle("crashPrompt"),
      launchAtStartup: toggle("launchAtStartup"),
      fileAssociations: toggle("fileAssociations"),
      autoUpdate: toggle("autoUpdate"),
      whatsNewDialog: toggle("whatsNewDialog"),
      receiveReminders: toggle("receiveReminders"),
      keepRunningInBackground: toggle("keepRunningInBackground"),
      readingNotifications: toggle("readingNotifications"),
      readingDailySummary: toggle("readingDailySummary"),
      readingWeeklyReview: toggle("readingWeeklyReview"),
      readingIdleNudge: toggle("readingIdleNudge"),
      readingNotificationTime: isTimeOfDay(parsed.readingNotificationTime)
        ? parsed.readingNotificationTime
        : DEFAULT_GENERAL_SETTINGS.readingNotificationTime,
    };
  } catch {
    return DEFAULT_GENERAL_SETTINGS;
  }
}

export function saveGeneralSettings(settings: GeneralSettings): void {
  localKV.setItem(STORAGE_KEY, JSON.stringify(settings));
}
