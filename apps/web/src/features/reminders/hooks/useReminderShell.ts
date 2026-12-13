/**
 * The app's side of reminder notifications, mounted once in App:
 *
 * - hands the native shell its strings in the current language (it posts the
 *   "missed reminders" notification by itself, maybe before any window, and
 *   labels the background-mode tray menu), and
 * - follows a tapped notification: to its book when it names one on the
 *   shelf; otherwise a plugin's notification to that plugin's settings page
 *   and a reminder's to Settings → Reminders.
 */
import { useEffect, useEffectEvent } from "react";
import { useSetAtom } from "jotai";
import { useLocale, useTranslation } from "../../../i18n";
import { createLogger } from "../../../platform/logger";
import { reminderDelivery } from "../../../platform/reminder-delivery";
import { settingsOpenAtom, settingsSectionRequestAtom } from "../../../state/ui";
import type { LibraryBook } from "../../library";

const log = createLogger("reminders");

export function useReminderShell({
  ready,
  books,
  openBook,
}: {
  /** The shelf is loaded, so a reminder's book can be found. */
  ready: boolean;
  books: LibraryBook[];
  openBook: (book: LibraryBook) => void;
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
    });
  }, [locale, t]);

  const follow = useEffectEvent(async () => {
    const opened = await reminderDelivery.takeOpened();
    if (!opened) return;
    const book = opened.bookId ? books.find((candidate) => candidate.id === opened.bookId) : undefined;
    if (book && !opened.missed) {
      openBook(book);
      return;
    }
    setSectionRequest(opened.pluginId ? `plugin:${opened.pluginId}` : "reminders");
    setSettingsOpen(true);
  });

  useEffect(() => {
    if (!ready) return;
    const take = () =>
      void follow().catch((error) => log.error("Opening what a reminder notification points to failed", error));
    take();
    return reminderDelivery.onOpened(take);
  }, [ready]);
}
