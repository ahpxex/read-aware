/**
 * The reading notifications' copy as the native shell takes it
 * (`reading_notifications::ReadingStrings`): sentences in the app's language
 * with `{book}`, `{duration}`, `{percent}` and `{n}` left for the shell to
 * fill, since it words each notification from the reading recorded when it
 * is sent — possibly with no window open.
 *
 * Numbers are templates of their own, built from `Intl` the way the app
 * formats them elsewhere. The shell fills in any number, so a template must
 * read right for every one: the short unit forms used here do not change
 * with the number in any of the app's languages (`reading-strings.test.ts`
 * holds that), unlike the long ones ("1 minute", "5 minutes").
 */
import type { TFunction } from "i18next";
import { numberFormatter, type AppLocale } from "../../../i18n";
import type { ReadingStrings } from "../../../platform/reminder-delivery";

/** How `format` writes `value`, with `{n}` in place of its number. */
export function numberTemplate(format: Intl.NumberFormat, value: number): string {
  return format
    .formatToParts(value)
    .map((part) => (part.type === "integer" ? "{n}" : part.value))
    .join("");
}

export function unitTemplate(locale: AppLocale, unit: "minute" | "hour"): string {
  return numberTemplate(numberFormatter(locale, { style: "unit", unit, unitDisplay: "short", useGrouping: false }), 38);
}

export function percentTemplate(locale: AppLocale): string {
  return numberTemplate(
    numberFormatter(locale, { style: "percent", maximumFractionDigits: 0, useGrouping: false }),
    0.38,
  );
}

/** Hours then minutes, joined the way the language lists units. */
export function hoursMinutesTemplate(locale: AppLocale): string {
  return new Intl.ListFormat(locale, { type: "unit", style: "narrow" }).format(["{hours}", "{minutes}"]);
}

/** Days with reading in a week (1–7), each as its own sentence. */
const WEEK_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;

export function readingStrings(t: TFunction<"settings">, locale: AppLocale): ReadingStrings {
  // The shell fills these itself; i18next passes them through untouched.
  const book = { book: "{book}" };
  const duration = { duration: "{duration}" };
  return {
    channel: t("reminders.reading.notice.channel"),
    minutes: unitTemplate(locale, "minute"),
    hours: unitTemplate(locale, "hour"),
    hoursMinutes: hoursMinutesTemplate(locale),
    percent: percentTemplate(locale),
    sentenceSeparator: t("reminders.reading.notice.sentenceSeparator"),
    dailyTitle: t("reminders.reading.notice.dailyTitle", duration),
    progressFinished: t("reminders.reading.notice.progressFinished", book),
    progressStarted: t("reminders.reading.notice.progressStarted", book),
    progressAt: t("reminders.reading.notice.progressAt", { ...book, percent: "{percent}" }),
    dailyAlso: t("reminders.reading.notice.dailyAlso", book),
    dailyAlsoMore: t("reminders.reading.notice.dailyAlsoMore", book),
    weeklyTitle: t("reminders.reading.notice.weeklyTitle", duration),
    weeklyDays: WEEK_DAYS.map((count) =>
      count === 7 ? t("reminders.reading.notice.weeklyEveryDay") : t("reminders.reading.notice.weeklyDays", { count }),
    ),
    weeklyTop: t("reminders.reading.notice.weeklyTop", book),
    idleTitle: t("reminders.reading.notice.idleTitle", book),
    idleInvite: t("reminders.reading.notice.idleInvite"),
    idleNextTitle: t("reminders.reading.notice.idleNextTitle"),
    idlePickNew: t("reminders.reading.notice.idlePickNew"),
    idleLaterTitle: t("reminders.reading.notice.idleLaterTitle"),
    idleLaterInvite: t("reminders.reading.notice.idleLaterInvite"),
    idleShelf: t("reminders.reading.notice.idleShelf"),
  };
}
