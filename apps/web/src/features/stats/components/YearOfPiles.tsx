import { useEffect, useMemo, useRef } from "react";
import { Body, Button } from "@read-aware/ui";
import { formatDate, formatDateRange, formatRoughDuration, useTranslation } from "@/i18n";
import type { LibraryBook } from "@/features/library";
import { useBookWords } from "../hooks/useBookWords";
import { useSpineColors } from "../hooks/useSpineColors";
import { stackPiles } from "../lib/piles";
import {
  dateOfKey,
  readingIn,
  shiftYear,
  totalMs,
  yearOfDay,
  type BookReading,
  type ReadingRecord,
} from "../lib/reading-record";
import { BookPile } from "./BookPile";
import { CoverGrid } from "./CoverGrid";
import { PeriodHeader } from "./PeriodHeader";

type Props = {
  record: ReadingRecord;
  year: string;
  /** The book followed through the year. */
  book: string | null;
  onYearChange: (year: string) => void;
  onBookChange: (bookId: string | null) => void;
  onOpenMonth: (month: string) => void;
  onOpenBook: (book: LibraryBook) => void;
};

const NO_BOOKS: LibraryBook[] = [];

/** A year as twelve piles of the books read each month, and below them their covers. */
export function YearOfPiles({ record, year, book, onYearChange, onBookChange, onOpenMonth, onOpenBook }: Props) {
  const { t } = useTranslation("stats");
  const words = useBookWords(record);
  const top = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLDivElement>(null);
  const readings = useMemo(() => readingIn(record.store, year), [record, year]);
  const months = useMemo(
    () =>
      Array.from({ length: 12 }, (_, index) => {
        const month = `${year}-${String(index + 1).padStart(2, "0")}`;
        return { month, readings: readingIn(record.store, month) };
      }),
    [record, year],
  );
  const { piles, height } = useMemo(() => stackPiles(months.map((month) => month.readings)), [months]);
  const books = useMemo(() => {
    const known = readings.flatMap(({ bookId }) => record.books.get(bookId) ?? []);
    return known.length ? known : NO_BOOKS;
  }, [readings, record]);
  const colors = useSpineColors(books);

  const finishedThen = ({ bookId }: BookReading) => record.finished.get(bookId)?.startsWith(year) ?? false;
  const done = readings
    .filter(finishedThen)
    .sort((a, b) => record.finished.get(b.bookId)!.localeCompare(record.finished.get(a.bookId)!));
  const others = readings
    .filter((reading) => !finishedThen(reading))
    .sort((a, b) => b.days.at(-1)!.localeCompare(a.days.at(-1)!));
  const chosen = readings.find(({ bookId }) => bookId === book);
  const chosenBook = chosen && record.books.get(chosen.bookId);
  const thisYear = yearOfDay(record.today);
  const lastMonth = months.findLastIndex((month) => month.readings.length > 0);

  // Where the year is wider than the page, it is seen from its latest month.
  useEffect(() => {
    const scroller = table.current;
    if (scroller) scroller.scrollLeft = ((lastMonth + 1) / 12) * scroller.scrollWidth - scroller.clientWidth;
  }, [year, lastMonth]);

  const pick = (bookId: string) => onBookChange(bookId === book ? null : bookId);
  const summary = () => {
    if (readings.length === 0) return t("year.none");
    const figures = {
      opened: t("year.opened", { count: readings.length }),
      duration: formatRoughDuration(totalMs(readings)),
    };
    return done.length
      ? t("year.summary", { ...figures, finished: t("year.finished", { count: done.length }) })
      : t("year.summaryUnfinished", figures);
  };

  return (
    <div ref={top} className="scroll-mt-8">
      <PeriodHeader
        title={formatDate(dateOfKey(year), { year: "numeric" })}
        previousLabel={t("year.previous")}
        nextLabel={t("year.next")}
        onPrevious={year > yearOfDay(record.first) ? () => onYearChange(shiftYear(year, -1)) : undefined}
        onNext={year < thisYear || year < yearOfDay(record.last) ? () => onYearChange(shiftYear(year, 1)) : undefined}
      >
        {/* Room for the longer of the two, so that the piles stand still when a book is picked. */}
        <div
          aria-live="polite"
          className="mt-2 min-h-[4.5rem] sm:min-h-12 max-w-[42rem] text-sm leading-6 text-fg-muted"
        >
          {chosen ? (
            <>
              <p className="truncate">
                <span className="font-serif text-base text-fg">{words.name(chosen.bookId)}</span>
                {chosenBook?.author && `  ${chosenBook.author}`}
              </p>
              <p className="flex flex-wrap items-baseline gap-x-4 tabular-nums">
                <span>
                  {t("year.chosen", {
                    range: formatDateRange(dateOfKey(chosen.days[0]!), dateOfKey(chosen.days.at(-1)!), {
                      month: "short",
                      day: "numeric",
                    }),
                    days: t("days", { count: chosen.days.length }),
                    duration: formatRoughDuration(chosen.ms),
                  })}
                </span>
                {chosenBook && (
                  <Button variant="link" size="sm" className="h-6 font-normal" onClick={() => onOpenBook(chosenBook)}>
                    {t("year.open")}
                  </Button>
                )}
              </p>
            </>
          ) : (
            <Body size="sm" className="leading-6 text-fg-muted">
              {summary()}
            </Body>
          )}
        </div>
      </PeriodHeader>
      {readings.length > 0 && (
        <div
          ref={table}
          className="-mx-6 mt-6 overflow-x-auto px-6 pointer-coarse:[scrollbar-width:none] pointer-coarse:[&::-webkit-scrollbar]:hidden"
        >
          <ol className="grid min-w-[58rem] grid-cols-12 gap-x-0">
            {months.map(({ month, readings: ofMonth }, index) => {
              const name = formatDate(dateOfKey(month), { month: "short" });
              return (
                <li key={month} className="flex flex-col text-center">
                  <BookPile
                    volumes={piles[index]!}
                    height={height}
                    record={record}
                    words={words}
                    colors={colors}
                    picked={chosen ? book : null}
                    onPick={pick}
                  />
                  <div className="flex h-12 flex-col justify-end border-t border-fg/70">
                    {ofMonth.length > 0 ? (
                      // The month and its hours in one button of a finger's size: a smaller one would reach up into the pile.
                      <Button
                        variant="link"
                        size="sm"
                        className="h-11 w-full flex-col gap-0 text-caption leading-5 font-normal"
                        onClick={() => onOpenMonth(month)}
                      >
                        <span>{name}</span>{" "}
                        <span className="text-eyebrow leading-5 text-fg-subtle tabular-nums">
                          {formatRoughDuration(totalMs(ofMonth))}
                        </span>
                      </Button>
                    ) : (
                      <p className="h-11 pt-0.5 text-caption leading-5 text-fg-muted">
                        {name}
                        {month <= record.today.slice(0, 7) && (
                          <span className="block text-eyebrow leading-5 text-fg-subtle">{t("year.nothing")}</span>
                        )}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}
      {[
        { id: "done", title: t("year.done"), readings: done },
        { id: "others", title: year === thisYear ? t("year.reading") : t("year.unfinished"), readings: others },
      ].map(
        (group) =>
          group.readings.length > 0 && (
            <CoverGrid
              key={group.id}
              title={group.title}
              readings={group.readings}
              record={record}
              words={words}
              picked={chosen ? book : null}
              onPick={(bookId) => {
                pick(bookId);
                // Its months and its days are told above, where the page may have been scrolled past.
                top.current?.scrollIntoView({ block: "nearest" });
              }}
            />
          ),
      )}
    </div>
  );
}
