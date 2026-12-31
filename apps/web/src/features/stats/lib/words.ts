/** Dates and times as the stats page says them. */
import { formatDate, formatRoughDuration } from "@/i18n";
import { formatReadingDuration } from "@/features/reader/runtime";
import { dateOfKey, isYear } from "./reading-record";

const HOUR = 3_600_000;

/** A time read: from twenty hours on, the hours are enough. */
export const spokenTime = (ms: number) => (ms < 20 * HOUR ? formatReadingDuration(ms) : formatRoughDuration(ms));

/** A time read, to the hour where it is one: beside a small calendar there is no room for more. */
export const roughTime = (ms: number) => (ms < HOUR ? formatReadingDuration(ms) : formatRoughDuration(ms));

export const spokenDay = (day: string) => formatDate(dateOfKey(day), { month: "long", day: "numeric" });
export const spokenWeekday = (day: string) =>
  formatDate(dateOfKey(day), { month: "long", day: "numeric", weekday: "long" });

export const spokenPeriod = (period: string) =>
  formatDate(dateOfKey(period), isYear(period) ? { year: "numeric" } : { year: "numeric", month: "long" });

/** A month within its year. In running text some languages decline it: `в декабре`, but `декабрь` alone. */
export const spokenMonth = (month: string) => formatDate(dateOfKey(month), { month: "long" });

/** The weekday under a day's number: in full where that is short, as in Chinese. */
export function weekdayBeside(day: string): string {
  const full = formatDate(dateOfKey(day), { weekday: "long" });
  return full.length <= 4 ? full : formatDate(dateOfKey(day), { weekday: "short" });
}
