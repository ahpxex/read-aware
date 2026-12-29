import { useEffect, useRef } from "react";
import { Button } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { formatDate, useTranslation } from "@/i18n";
import { dateOfKey, monthsOf, yearOfDay, type ReadingRecord } from "../lib/reading-record";

type Props = { record: ReadingRecord; period: string; onPeriodChange: (period: string) => void };

/** The year shown and its months, the latest first: beside the page, and on a phone in a row above it. */
export function PeriodNav({ record, period, onPeriodChange }: Props) {
  const { t } = useTranslation("stats");
  const year = yearOfDay(period);
  const row = useRef<HTMLElement>(null);
  // In a row the month shown may be out of sight; it is brought to where it can be read.
  useEffect(() => {
    const nav = row.current;
    const shown = nav?.querySelector<HTMLElement>('[aria-current="true"]');
    if (nav && shown) nav.scrollLeft = shown.offsetLeft - (nav.clientWidth - shown.offsetWidth) / 2;
  }, [period]);
  const entry = (key: string, label: string) => (
    <Button
      key={key}
      variant="link"
      size="sm"
      aria-current={key === period ? "true" : undefined}
      onClick={() => onPeriodChange(key)}
      className={cn(
        "h-7 shrink-0 font-normal whitespace-nowrap tabular-nums underline-offset-[6px] hover:no-underline",
        key === period ? "text-fg underline hover:text-fg hover:underline" : "text-fg-muted hover:text-fg",
      )}
    >
      {label}
    </Button>
  );
  return (
    <nav
      ref={row}
      aria-label={t("periods")}
      className="relative -mx-6 flex gap-5 overflow-x-auto px-6 pt-1 pb-4 [scrollbar-width:none] lg:sticky lg:top-8 lg:mx-0 lg:flex-col lg:items-start lg:gap-0.5 lg:self-start lg:overflow-visible lg:px-0 lg:pb-0"
    >
      {entry(year, t("wholeYear"))}
      {monthsOf(record, year)
        .reverse()
        .map((month) => entry(month, formatDate(dateOfKey(month), { month: "short" })))}
    </nav>
  );
}
