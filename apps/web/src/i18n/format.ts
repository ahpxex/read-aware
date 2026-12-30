/**
 * Locale-aware formatting layer.
 *
 * Everything that turns a number/date/duration into display text goes through
 * here so it follows the *app* language (not the OS locale, which is what a bare
 * `toLocaleString()` / `new Intl.*(undefined)` would use). All formatters read
 * the active locale from the i18next instance, so call sites stay parameterless
 * — but a component that renders formatted values with no `t()` nearby should
 * still call `useTranslation()` (or `useLocale()`) so it re-renders on a
 * language switch.
 */
import { i18n } from "./instance";
import { DEFAULT_LOCALE, type AppLocale } from "./config";

/** The language i18next is currently rendering in. */
export function currentLocale(): AppLocale {
  return (i18n.language as AppLocale) || DEFAULT_LOCALE;
}

function toDate(value: number | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

/**
 * Formatters are cached per locale and options. Constructing an Intl formatter
 * costs tens of microseconds — far more than formatting with one — and lists
 * format a value per row: a year's reading calendar alone formats hundreds of
 * dates. The key carries the locale, so a language switch picks up a new one.
 * Options are plain literals at every call site, so the set stays small; the
 * cap only guards against a caller that builds options from unbounded data.
 */
const FORMATTER_CACHE_LIMIT = 256;
const dateFormatters = new Map<string, Intl.DateTimeFormat>();
const numberFormatters = new Map<string, Intl.NumberFormat>();

function cached<T>(cache: Map<string, T>, locale: string, options: object | undefined, create: () => T): T {
  const key = `${locale}\u0000${options ? JSON.stringify(options) : ""}`;
  let formatter = cache.get(key);
  if (!formatter) {
    if (cache.size >= FORMATTER_CACHE_LIMIT) cache.clear();
    formatter = create();
    cache.set(key, formatter);
  }
  return formatter;
}

/** A shared `Intl.DateTimeFormat` for `locale` and `options`. */
export function dateFormatter(locale: string, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return cached(dateFormatters, locale, options, () => new Intl.DateTimeFormat(locale, options));
}

/** A shared `Intl.NumberFormat` for `locale` and `options`. */
export function numberFormatter(locale: string, options?: Intl.NumberFormatOptions): Intl.NumberFormat {
  return cached(numberFormatters, locale, options, () => new Intl.NumberFormat(locale, options));
}

/** Format an absolute timestamp/date. Defaults to a `Jan 5, 2026`-style date. */
export function formatDate(
  value: number | Date,
  options: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" },
): string {
  return dateFormatter(currentLocale(), options).format(toDate(value));
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return numberFormatter(currentLocale(), options).format(value);
}

const BYTE_UNITS = ["kilobyte", "megabyte", "gigabyte", "terabyte"] as const;

/**
 * A file or storage size with one decimal at most, in the language's own unit
 * names: `11.8 MB`, `1 GB`, `50 Mo`, `10 ГБ`. Steps are 1024, as storage
 * limits are counted.
 */
export function formatBytes(bytes: number): string {
  const locale = currentLocale();
  const size = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (size < 1024)
    return numberFormatter(locale, { style: "unit", unit: "byte", unitDisplay: "narrow" }).format(Math.round(size));
  let value = size;
  let unit: (typeof BYTE_UNITS)[number] = BYTE_UNITS[0];
  for (const next of BYTE_UNITS) {
    value /= 1024;
    unit = next;
    if (value < 1024) break;
  }
  return numberFormatter(locale, {
    style: "unit",
    unit,
    unitDisplay: "short",
    maximumFractionDigits: value >= 100 ? 0 : 1,
  }).format(value);
}

/** Wall-clock time, hour/minute in the locale's own cycle — like a status-bar clock. */
export function formatTime(value: number | Date): string {
  return dateFormatter(currentLocale(), { hour: "2-digit", minute: "2-digit" }).format(toDate(value));
}

/** Format a `0`–`100` value as a locale-correct percentage (`42%` / `42 %`). */
export function formatPercent(value0to100: number, fractionDigits = 0): string {
  return numberFormatter(currentLocale(), {
    style: "percent",
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(value0to100 / 100);
}

function unit(value: number, name: "hour" | "minute"): string {
  const locale = currentLocale();
  // The narrow Turkish minute is a bare "d", which nobody writes. The short one is "20 dk.",
  // and loses its full stop: a sentence that ends in a duration has its own.
  if (locale === "tr")
    return numberFormatter(locale, { style: "unit", unit: name, unitDisplay: "short" })
      .format(value)
      .replace(/\.$/, "");
  return numberFormatter(locale, { style: "unit", unit: name, unitDisplay: "narrow" }).format(value);
}

/** Compact, locale-aware reading duration: `<1m` → `42m` → `3h` → `3h 20m`. */
export function formatDuration(ms: number): string {
  if (!(ms > 0)) return unit(0, "minute");
  if (ms < 60_000) return `<${unit(1, "minute")}`;
  const totalMinutes = Math.round(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return unit(minutes, "minute");
  if (minutes === 0) return unit(hours, "hour");
  return `${unit(hours, "hour")} ${unit(minutes, "minute")}`;
}

/** A reading duration where the hours are enough, as in a sentence about a year: `42m`, then `285h`. */
export function formatRoughDuration(ms: number): string {
  return ms < 3_600_000 ? formatDuration(ms) : unit(Math.round(ms / 3_600_000), "hour");
}

const relativeFormatters = new Map<string, Intl.RelativeTimeFormat>();

/** The largest unit that still reads naturally, and how many seconds it holds. */
const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/**
 * How long ago (or how soon) `value` is from `now`, in the largest unit that
 * fits: `now`, `5 minutes ago`, `yesterday`, `3 weeks ago`. Under a minute
 * reads as now.
 */
export function formatRelativeTime(value: number | Date, now: number | Date = Date.now()): string {
  const seconds = Math.round((toDate(value).getTime() - toDate(now).getTime()) / 1000);
  const formatter = cached(
    relativeFormatters,
    currentLocale(),
    undefined,
    () => new Intl.RelativeTimeFormat(currentLocale(), { numeric: "auto" }),
  );
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size) return formatter.format(Math.trunc(seconds / size), unit);
  }
  return formatter.format(0, "second");
}

/** Names in a sentence, joined the way the language does: `A, B, and C`. */
export function formatList(items: readonly string[]): string {
  return new Intl.ListFormat(currentLocale(), { type: "conjunction" }).format(items);
}

/** From one day to another, what they share said once: `Mar 5 – 9`; one day is itself. */
export function formatDateRange(from: Date, to: Date, options: Intl.DateTimeFormatOptions): string {
  const locale = currentLocale();
  const format = dateFormatter(locale, options);
  // Chinese and Japanese ranges turn into bare numbers, 3/4 – 12/29, whatever is asked for.
  if (/^(?:zh|ja)/.test(locale)) {
    const [first, last] = [format.format(from), format.format(to)];
    return first === last ? first : `${first}${locale === "ja" ? "～" : " – "}${last}`;
  }
  return format.formatRange(from, to);
}

/**
 * Localized weekday names indexed by `Date.getDay()` (0 = Sunday … 6 = Saturday).
 * Anchored to a known week in UTC so the labels are deterministic.
 */
export function getWeekdayNames(
  style: "long" | "short" | "narrow" = "short",
  locale: string = currentLocale(),
): string[] {
  const fmt = dateFormatter(locale, { weekday: style, timeZone: "UTC" });
  // 2023-01-01 is a Sunday.
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(Date.UTC(2023, 0, 1 + i))));
}

/** Localized month names indexed 0 = January … 11 = December. */
export function getMonthNames(
  style: "long" | "short" | "narrow" = "short",
  locale: string = currentLocale(),
): string[] {
  const fmt = dateFormatter(locale, { month: style, timeZone: "UTC" });
  return Array.from({ length: 12 }, (_, i) => fmt.format(new Date(Date.UTC(2023, i, 15))));
}

/** Format an hour-of-day (0–23) as a locale-correct clock label (`3 PM` / `15`). */
export function formatHour(hour: number): string {
  const fmt = dateFormatter(currentLocale(), { hour: "numeric", timeZone: "UTC" });
  return fmt.format(new Date(Date.UTC(2023, 0, 1, hour)));
}
