/**
 * How a ringing alarm names its moment: "Tue, Jan 8, 7:05 AM", with the year
 * only when it is not this one. Pure; the caller passes its locale.
 */
import { dateFormatter } from "@/i18n/format";

/** A moment in this device's zone, with the year only when it is not this one. */
export function momentLabel(at: string | Date, locale: string, now = new Date()): string {
  const date = typeof at === "string" ? new Date(at) : at;
  return dateFormatter(locale, {
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}
