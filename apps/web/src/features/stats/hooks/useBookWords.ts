import { useMemo } from "react";
import { formatDate, formatPercent, useTranslation } from "@/i18n";
import { dateOfKey, yearOfDay, type ReadingRecord } from "../lib/reading-record";

export type BookWords = {
  name: (bookId: string) => string;
  /** In the quotation marks the language puts round a title. */
  title: (bookId: string) => string;
  /** How far the reader is with it: the day it was finished, or the share read. Null for a book that is gone. */
  state: (bookId: string) => string | null;
};

/** What the stats page calls a book, and how it says where the reader is with it. */
export function useBookWords(record: ReadingRecord): BookWords {
  const { t } = useTranslation("stats");
  return useMemo(() => {
    const name = (bookId: string) => record.books.get(bookId)?.title ?? t("goneBook");
    return {
      name,
      title: (bookId) => (record.books.has(bookId) ? t("bookTitle", { title: name(bookId) }) : t("goneBook")),
      state: (bookId) => {
        const book = record.books.get(bookId);
        if (!book) return null;
        const day = record.finished.get(bookId);
        if (day) {
          const year = yearOfDay(day) === yearOfDay(record.today) ? undefined : "numeric";
          return t("state.finishedOn", {
            date: formatDate(dateOfKey(day), { year, month: "short", day: "numeric" }),
          });
        }
        return book.readingStatus === "finished"
          ? t("state.finished")
          : t("state.at", { percent: formatPercent(book.progressPercent) });
      },
    };
  }, [record, t]);
}
