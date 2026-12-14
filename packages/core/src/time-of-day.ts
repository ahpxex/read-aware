/**
 * A local wall-clock time of day, stored as 24-hour `HH:MM`: a reminder's
 * weekly time, a plugin's `time` settings field, the hour reading
 * notifications come at. One answer for every layer that stores one.
 */
export function isTimeOfDay(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/u.test(value);
}
