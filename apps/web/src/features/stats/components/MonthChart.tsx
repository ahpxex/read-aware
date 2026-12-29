import { useState } from "react";
import { cn } from "@read-aware/ui/cn";
import { getWeekdayNames, useLocale, useTranslation } from "@/i18n";
import type { LibraryBook } from "@/features/library";
import type { BookWords } from "../hooks/useBookWords";
import { calendarMonth, firstWeekday, LEAFED_MS, readingIn, type ReadingRecord } from "../lib/reading-record";
import { spokenTime } from "../lib/words";
import { BookLine } from "./BookLine";
import { CalendarDay } from "./CalendarDay";
import { Told } from "./Told";

/** Books beside the calendar; more would outgrow it. */
const BESIDE = 5;

type Props = {
  record: ReadingRecord;
  words: BookWords;
  month: string;
  /** Leads to what the diary says of a day. */
  onPickDay: (day: string) => void;
  onOpenBook: (book: LibraryBook) => void;
};

/** A month as a calendar of the covers read each day, with its books beside it. */
export function MonthChart({ record, words, month, onPickDay, onOpenBook }: Props) {
  const { t } = useTranslation("stats");
  const locale = useLocale();
  const [day, setDay] = useState<string | null>(null);
  const weekStart = firstWeekday(locale);
  const weekdays = getWeekdayNames("narrow", locale);
  const { lead, days } = calendarMonth(month, weekStart);
  const readings = readingIn(record, month);
  const worth = readings.filter(({ ms }) => ms >= LEAFED_MS);
  const beside = (worth.length ? worth : readings).slice(0, BESIDE);
  const ofDay = day ? new Set(record.days.get(day)?.map(({ bookId }) => bookId)) : null;
  return (
    <div className="ra-motion-fade-in">
      <Told record={record} words={words} period={month} day={day} />
      <div className="mt-6 flex flex-wrap items-start gap-x-10 gap-y-7">
        <div
          className="max-w-[28rem] min-w-0 flex-1 basis-72"
          onPointerLeave={() => setDay(null)}
          onBlur={() => setDay(null)}
        >
          <div aria-hidden="true" className="grid grid-cols-7 pb-2 text-caption text-fg-subtle">
            {weekdays.map((_, index) => (
              <span key={index}>{weekdays[(index + weekStart) % 7]}</span>
            ))}
          </div>
          <ol className="grid grid-cols-7 gap-y-3">
            {days.map((key, index) => (
              <li key={key} style={index === 0 ? { gridColumnStart: lead + 1 } : undefined}>
                <CalendarDay
                  day={key}
                  readings={record.days.get(key) ?? []}
                  record={record}
                  words={words}
                  pointedAt={key === day}
                  onPoint={() => setDay(key)}
                  onPick={() => onPickDay(key)}
                />
              </li>
            ))}
          </ol>
        </div>
        <div className="min-w-0 sm:w-48 sm:pt-6">
          <ul className="flex flex-wrap gap-x-9 gap-y-4 sm:flex-col sm:flex-nowrap">
            {beside.map(({ bookId, ms, days: read }) => (
              <li
                key={bookId}
                className={cn("min-w-0 transition-opacity", ofDay?.size && !ofDay.has(bookId) && "opacity-35")}
              >
                <BookLine
                  book={record.books.get(bookId)!}
                  name={words.name(bookId)}
                  lines={[t("daysAndTime", { days: t("days", { count: read.length }), duration: spokenTime(ms) })]}
                  small
                  onOpen={onOpenBook}
                />
              </li>
            ))}
          </ul>
          {readings.length > beside.length && (
            <p className="mt-4 text-caption text-fg-subtle">
              {t("moreBooks", { count: readings.length - beside.length })}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
