import { useTranslation } from "react-i18next";
import { Select } from "./Select";
import { cn } from "./lib/cn";

/**
 * A calendar date, picked rather than typed — TimeField's sibling.
 *
 * Three dropdowns (year, month, day) over one `YYYY-MM-DD` value, in the
 * order the locale writes a date (year–month–day in Chinese and Japanese,
 * month–day–year in American English, day–month–year in most of Europe).
 * A native `<input type="date">` looks like the platform, not this design
 * system, and a typed date is ambiguous across locales.
 *
 * The value is a civil date with no time zone; pair it with a TimeField for a
 * moment. Days past the end of the chosen month clamp to its last day, and a
 * pick outside `min`/`max` clamps to the nearer bound.
 */
type DateFieldProps = {
  label: string;
  /** `YYYY-MM-DD`. An unparseable value shows as unset. */
  value?: string;
  onChange?: (value: string) => void;
  /** BCP 47 locale for month names and field order. Defaults to the runtime's. */
  locale?: string;
  /**
   * First and last selectable year. Default to the years of `min`/`max`, or
   * else this year and the next two.
   */
  minYear?: number;
  maxYear?: number;
  /**
   * Earliest and latest selectable dates, `YYYY-MM-DD`, inclusive. Months and
   * days outside them are not offered (the current value's stay, so a stored
   * out-of-range date still reads as itself), and a pick that would land
   * outside them clamps to the nearer bound.
   */
  min?: string;
  max?: string;
  helperText?: string;
  error?: string;
  /** Accessible names for the three dropdowns. Default to the "ui" namespace's localized copy. */
  yearLabel?: string;
  monthLabel?: string;
  dayLabel?: string;
  disabled?: boolean;
  className?: string;
};

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

/** `YYYY-MM-DD` → its numeric parts; null when it is not a real date. */
export function splitDateValue(value: string | undefined): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((value ?? "").trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

type Part = "year" | "month" | "day";

/** The order `locale` writes year, month and day in. */
export function dateFieldOrder(locale?: string): Part[] {
  try {
    const parts = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" })
      .formatToParts(new Date(Date.UTC(2001, 10, 22)))
      .map((part) => part.type)
      .filter((type): type is Part => type === "year" || type === "month" || type === "day");
    if (parts.length === 3) return parts;
  } catch {
    // An unknown locale tag: fall through to ISO order.
  }
  return ["year", "month", "day"];
}

export function DateField({
  label,
  value,
  onChange,
  locale,
  minYear,
  maxYear,
  min,
  max,
  helperText,
  error,
  yearLabel,
  monthLabel,
  dayLabel,
  disabled,
  className,
}: DateFieldProps) {
  const { t } = useTranslation("ui");
  const parsed = splitDateValue(value);
  const lower = splitDateValue(min);
  const upper = splitDateValue(max);
  const hasError = !!error;
  const thisYear = new Date().getFullYear();
  const firstYear = minYear ?? lower?.year ?? Math.min(thisYear, upper?.year ?? thisYear);
  const lastYear = Math.max(maxYear ?? upper?.year ?? Math.max(thisYear, firstYear) + 2, firstYear);
  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, index) => firstYear + index);
  // A stored year outside the window stays selectable instead of reading as unset.
  if (parsed && !years.includes(parsed.year)) {
    years.push(parsed.year);
    years.sort((a, b) => a - b);
  }

  const monthName = (() => {
    try {
      const format = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
      return (month: number) => format.format(new Date(Date.UTC(2001, month - 1, 1)));
    } catch {
      return (month: number) => pad(month);
    }
  })();
  const dayCount = parsed ? daysInMonth(parsed.year, parsed.month) : 31;
  const format = (year: number, month: number, day: number) => `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
  const lowerValue = lower && format(lower.year, lower.month, lower.day);
  const upperValue = upper && format(upper.year, upper.month, upper.day);
  // Without a chosen year and month every month and day stays on offer; the
  // pick then clamps into range.
  const monthInRange = (month: number) =>
    !parsed ||
    month === parsed.month ||
    ((!lower || parsed.year > lower.year || month >= lower.month) &&
      (!upper || parsed.year < upper.year || month <= upper.month));
  const dayInRange = (day: number) => {
    if (!parsed || day === parsed.day) return true;
    const date = format(parsed.year, parsed.month, day);
    return (!lowerValue || date >= lowerValue) && (!upperValue || date <= upperValue);
  };

  const options: Record<Part, { value: string; label: string }[]> = {
    year: years.map((year) => ({ value: String(year), label: String(year) })),
    month: Array.from({ length: 12 }, (_, index) => index + 1)
      .filter(monthInRange)
      .map((month) => ({ value: pad(month), label: monthName(month) })),
    day: Array.from({ length: dayCount }, (_, index) => index + 1)
      .filter(dayInRange)
      .map((day) => ({ value: pad(day), label: String(day) })),
  };
  const current: Record<Part, string> = parsed
    ? { year: String(parsed.year), month: pad(parsed.month), day: pad(parsed.day) }
    : { year: "", month: "", day: "" };
  const names: Record<Part, string> = {
    year: yearLabel ?? t("date.year"),
    month: monthLabel ?? t("date.month"),
    day: dayLabel ?? t("date.day"),
  };
  const widths: Record<Part, string> = { year: "w-28", month: "w-36", day: "w-20" };

  // Half a date is not a date: the untouched parts complete from the current
  // value (or today), the day clamps to the chosen month's length, and the
  // date clamps into `min`/`max`.
  const emit = (part: Part, next: string) => {
    const today = new Date();
    const base = parsed ?? { year: today.getFullYear(), month: today.getMonth() + 1, day: today.getDate() };
    const merged = { ...base, [part]: Number(next) };
    const day = Math.min(merged.day, daysInMonth(merged.year, merged.month));
    const date = format(merged.year, merged.month, day);
    onChange?.(lowerValue && date < lowerValue ? lowerValue : upperValue && date > upperValue ? upperValue : date);
  };

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <span
        className={cn(
          "font-sans text-[13px] font-medium",
          hasError ? "text-red-700 dark:text-red-400" : "text-fg-muted",
        )}
      >
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {dateFieldOrder(locale).map((part) => (
          <Select
            key={part}
            ariaLabel={`${label} — ${names[part]}`}
            variant="outlined"
            options={options[part]}
            value={current[part]}
            placeholder="--"
            disabled={disabled}
            className={widths[part]}
            onChange={(next) => emit(part, next)}
          />
        ))}
      </div>
      {hasError && <p className="text-[11px] leading-tight text-red-700">{error}</p>}
      {!hasError && helperText && <p className="text-[11px] leading-tight text-fg-muted">{helperText}</p>}
    </div>
  );
}
