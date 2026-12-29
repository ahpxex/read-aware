import { Fragment } from "react";
import { formatDate, useTranslation } from "@/i18n";
import type { LibraryBook } from "@/features/library";
import type { BookWords } from "../hooks/useBookWords";
import { BOOK, bookPlaces, spaceAfter } from "../lib/book-sentence";
import { linesOf, type DiaryEntry, type DiaryLine } from "../lib/diary";
import { dateOfKey, LEAFED_MS, type ReadingRecord } from "../lib/reading-record";
import { spokenTime, weekdayBeside } from "../lib/words";
import { BookFace } from "./BookFace";
import { BookSentence } from "./BookSentence";
import { Passages } from "./Passages";

type Props = {
  entry: DiaryEntry;
  record: ReadingRecord;
  words: BookWords;
  onOpenBook: (book: LibraryBook) => void;
};

/** One entry of the diary: the day, what was read on it, and what was marked. */
export function DiaryDay({ entry, record, words, onOpenBook }: Props) {
  const { t } = useTranslation("stats");
  const { from, to, readings, finished, marks } = entry;
  const books = [...new Set([...readings.map(({ bookId }) => bookId), ...finished])];
  // The covers of what was read; of what was only leafed through, one where there is nothing else.
  const faces = books.filter(
    (bookId, index) =>
      index === 0 || finished.includes(bookId) || readings.some((r) => r.bookId === bookId && r.ms >= LEAFED_MS),
  );
  const sentence = (line: DiaryLine): { text: string; bookIds: string[] } => {
    switch (line.says) {
      case "leafed":
      case "alsoLeafed": {
        const { places, named } = bookPlaces(line.bookIds.length, (count) => t("told.moreBooks", { count }));
        return { text: t(`diary.${line.says}`, { books: places }), bookIds: line.bookIds.slice(0, named) };
      }
      case "finishedOnly":
        return { text: t("diary.finishedOnly", { book: BOOK }), bookIds: [line.bookId] };
      case "days":
        return {
          text: t("diary.days", { book: BOOK, count: line.count, duration: spokenTime(line.ms) }),
          bookIds: [line.bookId],
        };
      default:
        return {
          text: t(`diary.${line.says}`, { book: BOOK, duration: spokenTime(line.ms) }),
          bookIds: [line.bookId],
        };
    }
  };
  const lines = linesOf(record, entry).map(sentence);
  return (
    <div className="flex items-start gap-x-6 sm:gap-x-8">
      <h3 className="w-10 shrink-0 sm:w-16">
        <span className="block font-serif text-2xl leading-8 whitespace-nowrap text-fg tabular-nums">
          {Number(to.slice(-2))}
        </span>{" "}
        <span className="block text-caption whitespace-nowrap text-fg-subtle">
          {from === to ? weekdayBeside(to) : t("diary.since", { day: formatDate(dateOfKey(from), { day: "numeric" }) })}
        </span>
      </h3>
      <div className="max-w-[34rem] min-w-0 flex-1 pt-1">
        {lines.length > 0 && (
          <p className="font-serif text-base leading-7 text-fg-muted tabular-nums">
            {lines.map(({ text, bookIds }, index) => (
              <Fragment key={bookIds.join()}>
                {index > 0 && spaceAfter(lines[index - 1]!.text)}
                <BookSentence bookIds={bookIds} record={record} words={words} onOpen={onOpenBook}>
                  {text}
                </BookSentence>
              </Fragment>
            ))}
          </p>
        )}
        {marks.length > 0 && (
          <Passages
            marks={marks}
            words={words}
            named={new Set([...books, ...marks.map(({ bookId }) => bookId)]).size > 1 || books.length === 0}
          />
        )}
      </div>
      <div className="hidden shrink-0 gap-1.5 pt-1.5 sm:flex">
        {faces.slice(0, 3).map((bookId) => (
          <BookFace
            key={bookId}
            book={record.books.get(bookId)}
            className="h-[3.75rem] w-10 rounded-fine font-serif text-2xl"
          />
        ))}
      </div>
    </div>
  );
}
