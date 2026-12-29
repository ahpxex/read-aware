import { memo } from "react";
import { cn } from "@read-aware/ui/cn";
import { BookFace } from "@/features/library";
import { useLocale, useTranslation } from "@/i18n";
import {
  calendarMonth,
  daysIn,
  firstWeekday,
  lastDay,
  monthsOf,
  timeIn,
  type ReadingRecord,
} from "../lib/reading-record";
import { roughTime, spokenMonth } from "../lib/words";
import { FOCUS } from "./focus";

type Props = {
  record: ReadingRecord;
  year: string;
  /** The day pointed at. */
  day: string | null;
  /** The book pointed at: only its days stand out. */
  bookId: string | null;
  onOpenMonth: (month: string) => void;
};

/** A year as small calendars, a cover for each day read; each leads to its month. */
export function YearCalendars({ record, year, day, bookId, onOpenMonth }: Props) {
  const { t } = useTranslation("stats");
  const weekStart = firstWeekday(useLocale());
  const until = lastDay(record);
  return (
    <ol className="grid grid-cols-2 gap-x-6 gap-y-8 sm:grid-cols-3 sm:gap-x-8 lg:grid-cols-4">
      {monthsOf(record, year).map((month) => {
        const { lead, days } = calendarMonth(month, weekStart);
        return (
          <li key={month}>
            {/* oxlint-disable-next-line react/forbid-elements -- a month drawn as its days, opened as one */}
            <button
              type="button"
              onClick={() => onOpenMonth(month)}
              className={cn("group block w-full rounded-fine text-left", FOCUS)}
            >
              <span className="flex items-baseline justify-between gap-2 whitespace-nowrap">
                <span className="font-serif text-lg leading-7 text-fg underline-offset-4 group-hover:underline">
                  {spokenMonth(month)}
                </span>{" "}
                <span className="text-caption text-fg-muted tabular-nums">
                  {daysIn(record, month).length ? roughTime(timeIn(record, month)) : t("year.nothing")}
                </span>
              </span>
              {/* What it draws, the month itself says. */}
              <span aria-hidden="true" className="mt-2 grid grid-cols-7 gap-[3px]">
                {days.map((key, index) => (
                  <span
                    key={key}
                    data-day={key <= until ? key : undefined}
                    style={index === 0 ? { gridColumnStart: lead + 1 } : undefined}
                    className="flex aspect-[2/3] items-center justify-center"
                  >
                    {key <= until && <DayFace record={record} day={key} bookId={bookId} pointedAt={key === day} />}
                  </span>
                ))}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

type FaceProps = { record: ReadingRecord; day: string; bookId: string | null; pointedAt: boolean };

/** A day: the cover of the book read longest on it, or of the book asked for; a dot without one. */
const DayFace = memo(function DayFace({ record, day, bookId, pointedAt }: FaceProps) {
  const readings = record.days.get(day);
  if (!readings) return <span className={cn("size-0.5 rounded-full", pointedAt ? "bg-fg" : "bg-fg/25")} />;
  const asked = !!bookId && readings.some((reading) => reading.bookId === bookId);
  return (
    <BookFace
      book={record.books.get(asked ? bookId : readings[0]!.bookId)}
      className={cn(
        "h-full w-full rounded-fine font-serif text-sm transition-opacity",
        bookId && !asked && "opacity-15",
        pointedAt && "ring-1 ring-fg ring-offset-1 ring-offset-paper",
      )}
    />
  );
});
