/**
 * The app's side of reminder notifications, mounted once in App:
 *
 * - hands the native shell its strings in the current language (it posts the
 *   "missed reminders" notification by itself, maybe before any window,
 *   labels the background-mode tray menu, the buttons of an alarm the phone
 *   rings with the app closed, and words the reading notifications), and
 * - follows a tapped notification or ringing Android alarm (an app link): a
 *   reading notification to the statistics, its book or the shelf; any other
 *   to its book when it names one on the shelf; otherwise a plugin's
 *   notification to that plugin's settings page and a reminder's to the
 *   `reminders` section, the page of the plugin that provides them.
 */
import { useEffect, useEffectEvent } from "react";
import { useSetAtom } from "jotai";
import { useLocale, useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";
import { reminderDelivery, type OpenedNotification } from "@/platform/reminder-delivery";
import { settingsOpenAtom, settingsSectionRequestAtom, type TopNav } from "@/state/ui";
import type { LibraryBook } from "@/features/library";
import { readingStrings } from "../lib/reading-strings";
import { SNOOZE_MINUTES } from "./useAlarmRinger";

const log = createLogger("reminders");

export function useReminderShell({
  ready,
  books,
  openBook,
  openSurface,
}: {
  /** The shelf is loaded, so a reminder's book can be found. */
  ready: boolean;
  books: LibraryBook[];
  openBook: (book: LibraryBook) => void;
  /** Show a top-level surface, closing the book open in the reader. */
  openSurface: (surface: TopNav) => void;
}): void {
  const { t } = useTranslation("settings");
  const locale = useLocale();
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  const setSectionRequest = useSetAtom(settingsSectionRequestAtom);

  useEffect(() => {
    reminderDelivery.publishShellStrings({
      missedTitle: t("reminders.shell.missedTitle"),
      listSeparator: t("reminders.shell.listSeparator"),
      trayOpen: t("general.desktopIntegration.keepRunningInBackground.trayOpen"),
      trayQuit: t("general.desktopIntegration.keepRunningInBackground.trayQuit"),
      alarmStop: t("reminders.alarm.stop"),
      alarmSnooze: t("reminders.alarm.snooze", { minutes: SNOOZE_MINUTES }),
      alarmSnoozeMinutes: SNOOZE_MINUTES,
      alarmChannel: t("reminders.shell.alarmChannel"),
      reminderChannel: t("reminders.shell.reminderChannel"),
      reading: readingStrings(t, locale),
    });
  }, [locale, t]);

  const go = useEffectEvent((opened: OpenedNotification) => {
    const book = opened.bookId ? books.find((candidate) => candidate.id === opened.bookId) : undefined;
    if (book && !opened.missed) {
      openBook(book);
      return;
    }
    if (opened.reading) {
      // A book since removed leaves the shelf to choose from.
      setSettingsOpen(false);
      openSurface(opened.reading === "stats" ? "stats" : "shelf");
      return;
    }
    setSectionRequest(opened.pluginId ? `plugin:${opened.pluginId}` : "reminders");
    setSettingsOpen(true);
  });

  useEffect(() => {
    if (!ready) return;
    const take = () =>
      void reminderDelivery
        .takeOpened()
        .then((opened) => opened && go(opened))
        .catch((error) => log.error("Opening what a reminder notification points to failed", error));
    take();
    const stopTaps = reminderDelivery.onOpened(take);
    let disposed = false;
    let stopLinks: (() => void) | null = null;
    reminderDelivery
      .onOpenedLink((opened) => go(opened))
      .then((unlisten) => {
        if (disposed) unlisten();
        else stopLinks = unlisten;
      })
      .catch((error) => log.error("Following ringing alarms' links failed", error));
    return () => {
      disposed = true;
      stopTaps();
      stopLinks?.();
    };
  }, [ready]);
}
