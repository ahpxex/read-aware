import { useMemo } from "react";
import { Body } from "@read-aware/ui";
import { formatDate, formatList, getWeekdayNames, useLocale, useTranslation } from "@/i18n";
import { formatReadingDuration } from "@/features/reader";
import type { LibraryBook } from "@/features/library";
import { useBookWords } from "../hooks/useBookWords";
import type { DayMarks } from "../hooks/useDayMarks";
import {
  calendarMonth,
  countDays,
  dateOfKey,
  firstWeekday,
  monthOfDay,
  readingByDay,
  readingIn,
  shiftMonth,
  totalMs,
  type ReadingRecord,
} from "../lib/reading-record";
import { BookLine } from "./BookLine";
import { CalendarDay } from "./CalendarDay";
import { DayPassages } from "./DayPassages";
import { PeriodHeader } from "./PeriodHeader";

/** Titles named in the sentence about a month; more are counted. */
const NAMED = 3;

type Props = {
  record: ReadingRecord;
  month: string;
  /** The day opened in it. */
  day: string | null;
  /** What was marked on that day. */
  dayMarks: DayMarks;
  onMonthChange: (month: string) => void;
  onDayChange: (day: string | null) => void;
  onOpenBook: (book: LibraryBook) => void;
};

/** A month as a calendar of the covers read each day, and beside it the books of the month or of the day picked. */
export function MonthOfCovers({ record, month, day, dayMarks, onMonthChange, onDayChange, onOpenBook }: Props) {
  const { t } = useTranslation("stats");
  const locale = useLocale();
  const words = useBookWords(record);
  const readings = useMemo(() => readingIn(record.store, month), [record, month]);
  const byDay = useMemo(() => readingByDay(record.store, month), [record, month]);
  const weekStart = firstWeekday(locale);
  const weekdays = getWeekdayNames("narrow", locale);
  const { lead, days } = calendarMonth(month, weekStart);
  const finished = readings.filter(({ bookId }) => record.finished.get(bookId)?.startsWith(month));
  const latest = record.last > record.today ? record.last : record.today;
  const ofDay = day ? byDay.get(day) : undefined;

  const sentence = () => {
    if (readings.length === 0) return t("month.none");
    const read = t("month.read", { count: countDays(readings), duration: formatReadingDuration(totalMs(readings)) });
    if (finished.length === 0) return read;
    const done =
      finished.length > NAMED
        ? t("month.finishedBooks", { count: finished.length })
        : t("month.finished", { titles: formatList(finished.map(({ bookId }) => words.title(bookId))) });
    return t("month.both", { read, finished: done });
  };

  return (
    <>
      <PeriodHeader
        title={formatDate(dateOfKey(month), { year: "numeric", month: "long" })}
        previousLabel={t("month.previous")}
        nextLabel={t("month.next")}
        onPrevious={month > monthOfDay(record.first) ? () => onMonthChange(shiftMonth(month, -1)) : undefined}
        onNext={month < monthOfDay(latest) ? () => onMonthChange(shiftMonth(month, 1)) : undefined}
      >
        <Body size="sm" className="mt-2 max-w-[42rem] leading-6 text-fg-muted">
          {sentence()}
        </Body>
      </PeriodHeader>
      <div className="mt-8 grid items-start gap-x-20 gap-y-12 lg:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
        <div>
          <div aria-hidden="true" className="grid grid-cols-7 gap-x-1.5 sm:gap-x-4">
            {weekdays.map((_, index) => (
              <div key={index} className="pb-2 text-eyebrow text-fg-subtle">
                {weekdays[(index + weekStart) % 7]}
              </div>
            ))}
          </div>
          <ol className="grid grid-cols-7 gap-x-1.5 gap-y-2.5 sm:gap-x-4">
            {days.map((key, index) => (
              <li key={key} style={index === 0 ? { gridColumnStart: lead + 1 } : undefined}>
                <CalendarDay
                  day={key}
                  readings={byDay.get(key) ?? []}
                  record={record}
                  words={words}
                  picked={key === day}
                  dimmed={!!ofDay && key !== day}
                  onPick={() => onDayChange(key === day ? null : key)}
                />
              </li>
            ))}
          </ol>
        </div>
        {day && ofDay ? (
          <section key={day} aria-labelledby="stats-day" className="ra-motion-fade-in lg:pt-7">
            <h3 id="stats-day" className="text-base font-semibold text-fg">
              {formatDate(dateOfKey(day), { weekday: "long", month: "long", day: "numeric" })}
            </h3>
            <ul className="mt-4 space-y-5">
              {ofDay.map(({ bookId, ms }) => (
                <li key={bookId}>
                  <BookLine
                    book={record.books.get(bookId)}
                    name={words.name(bookId)}
                    lines={[formatReadingDuration(ms), record.finished.get(bookId) === day ? t("day.finished") : null]}
                    onOpen={onOpenBook}
                  />
                </li>
              ))}
            </ul>
            <DayPassages dayMarks={dayMarks} words={words} severalBooks={ofDay.length > 1} />
          </section>
        ) : (
          readings.length > 0 && (
            <section aria-labelledby="stats-month" className="lg:pt-7">
              <h3 id="stats-month" className="text-base font-semibold text-fg">
                {t("month.books")}
              </h3>
              <ul className="mt-4 space-y-5">
                {readings.map(({ bookId, ms, days: read }) => (
                  <li key={bookId}>
                    <BookLine
                      book={record.books.get(bookId)}
                      name={words.name(bookId)}
                      lines={[
                        t("daysAndTime", {
                          days: t("days", { count: read.length }),
                          duration: formatReadingDuration(ms),
                        }),
                        words.state(bookId),
                      ]}
                      onOpen={onOpenBook}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )
        )}
      </div>
    </>
  );
}
