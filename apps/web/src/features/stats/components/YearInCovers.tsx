import { useMemo, useState, type PointerEvent } from "react";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import type { LibraryBook } from "@/features/library";
import type { BookWords } from "../hooks/useBookWords";
import { booksOfYear, daysIn, type ReadingRecord } from "../lib/reading-record";
import { spokenTime } from "../lib/words";
import { BookLine } from "./BookLine";
import { RemovedTime, saysRemoved } from "./RemovedTime";
import { Told } from "./Told";
import { YearCalendars } from "./YearCalendars";

type Props = {
  record: ReadingRecord;
  words: BookWords;
  year: string;
  onOpenMonth: (month: string) => void;
  onOpenBook: (book: LibraryBook) => void;
};

/** A year: a small calendar of covers for each month, and the books it went by with. */
export function YearInCovers({ record, words, year, onOpenMonth, onOpenBook }: Props) {
  const { t } = useTranslation("stats");
  const [day, setDay] = useState<string | null>(null);
  const [bookId, setBookId] = useState<string | null>(null);
  const { books, leafed } = useMemo(() => booksOfYear(record, year), [record, year]);
  const pointAt = ({ target }: PointerEvent) =>
    setDay((target as Element).closest<HTMLElement>("[data-day]")?.dataset.day ?? null);
  const readAnything = daysIn(record, year).length > 0;
  return (
    <>
      {readAnything ? (
        <div className="mt-8">
          <Told record={record} words={words} period={year} day={day} />
        </div>
      ) : (
        books.length === 0 &&
        !saysRemoved(record, year) && <p className="mt-10 font-serif text-lg text-fg-muted">{t("year.none")}</p>
      )}
      <div
        className="mt-6"
        onPointerMove={readAnything ? pointAt : undefined}
        onPointerDown={readAnything ? pointAt : undefined}
        onPointerLeave={() => setDay(null)}
      >
        <YearCalendars record={record} year={year} day={day} bookId={bookId} onOpenMonth={onOpenMonth} />
      </div>
      {books.length > 0 && (
        <section aria-labelledby="stats-year-books" className="mt-14">
          <h3 id="stats-year-books" className="text-base font-semibold text-fg">
            {t("year.books")}
          </h3>
          <ul
            className="mt-5 grid gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-3"
            onPointerLeave={() => setBookId(null)}
            onBlur={() => setBookId(null)}
          >
            {books.map(({ bookId: id, ms, days }) => (
              <li
                key={id}
                onPointerEnter={() => setBookId(id)}
                onFocus={() => setBookId(id)}
                className={cn("min-w-0 transition-opacity", bookId && bookId !== id && "opacity-50")}
              >
                <BookLine
                  book={record.books.get(id)!}
                  name={words.name(id)}
                  lines={[
                    days.length > 0
                      ? t("daysAndTime", { days: t("days", { count: days.length }), duration: spokenTime(ms) })
                      : null,
                    words.state(id),
                  ]}
                  onOpen={onOpenBook}
                />
              </li>
            ))}
          </ul>
          {leafed > 0 && <p className="mt-6 text-label text-fg-subtle">{t("year.leafed", { count: leafed })}</p>}
        </section>
      )}
      <RemovedTime record={record} period={year} />
    </>
  );
}
