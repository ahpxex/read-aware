import { useTranslation } from "@/i18n";
import type { BookWords } from "../hooks/useBookWords";
import { useSaidTime } from "../hooks/useSaidTime";
import { bookPlaces, spaceAfter } from "../lib/book-sentence";
import { daysIn, isYear, monthsOf, timeIn, totalMs, type ReadingRecord } from "../lib/reading-record";
import { spokenDay, spokenMonth, spokenWeekday } from "../lib/words";
import { BookSentence } from "./BookSentence";

type Props = {
  record: ReadingRecord;
  words: BookWords;
  period: string;
  /** The day pointed at. */
  day: string | null;
};

/** What a chart says in words: the month or the year in a sentence, or the day pointed at. */
export function Told({ record, words, period, day }: Props) {
  return (
    <p className="min-h-14 font-serif text-base leading-7 text-fg-muted tabular-nums sm:min-h-7">
      {day ? <OfDay record={record} words={words} day={day} /> : <OfPeriod record={record} period={period} />}
    </p>
  );
}

function OfPeriod({ record, period }: Pick<Props, "record" | "period">) {
  const { t } = useTranslation("stats");
  const said = useSaidTime();
  const days = daysIn(record, period);
  if (days.length === 0) return null;
  const read = t("told.read", { count: days.length, duration: said(timeIn(record, period)) });
  // Of one there is no longest to tell.
  const longest = <T,>(items: readonly T[], time: (item: T) => number) =>
    items.reduce((best, item) => (time(item) > time(best) ? item : best));
  if (isYear(period)) {
    const months = monthsOf(record, period).filter((month) => timeIn(record, month) > 0);
    if (months.length === 1) return read;
    const month = longest(months, (each) => timeIn(record, each));
    const duration = said(timeIn(record, month));
    return `${read}${spaceAfter(read)}${t("told.fullestMonth", { month: spokenMonth(month), duration })}`;
  }
  if (days.length === 1) return read;
  const time = (day: string) => totalMs(record.days.get(day)!);
  const day = longest(days, time);
  return `${read}${spaceAfter(read)}${t("told.longestDay", { date: spokenDay(day), duration: said(time(day)) })}`;
}

function OfDay({ record, words, day }: { record: ReadingRecord; words: BookWords; day: string }) {
  const { t } = useTranslation("stats");
  const said = useSaidTime();
  const date = spokenWeekday(day);
  const readings = record.days.get(day);
  // Something was read, but it can no longer be said what.
  if (!readings) return record.removed.has(day) ? t("told.dayRemoved", { date }) : t("told.dayNone", { date });
  const { places, named } = bookPlaces(readings.length, (count) => t("told.moreBooks", { count }));
  return (
    <BookSentence bookIds={readings.slice(0, named).map(({ bookId }) => bookId)} record={record} words={words}>
      {t("told.day", { date, duration: said(totalMs(readings)), books: places })}
    </BookSentence>
  );
}
