/**
 * A local wall-clock time of day, stored as 24-hour `HH:MM`: a reminder's
 * weekly time, a plugin's `time` settings field, the hour reading
 * notifications come at. One answer for every layer that stores one.
 */
export function isTimeOfDay(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/u.test(value);
}

/**
 * A civil calendar date, stored as `YYYY-MM-DD` with no time zone: a plugin's
 * `date` form field, a one-off reminder's day. The day must exist in its
 * month (no Feb 30). Two such strings compare in calendar order as plain
 * strings, which is how declared `min`/`max` bounds are checked.
 */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  // Day 0 of the next month is this month's last day. setUTCFullYear, unlike
  // Date.UTC, keeps years below 100 as written.
  const lastDay = new Date(0);
  lastDay.setUTCFullYear(year, month, 0);
  return day <= lastDay.getUTCDate();
}
