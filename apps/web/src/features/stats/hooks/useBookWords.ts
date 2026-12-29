import { useMemo } from "react";
import { formatDate, formatPercent, useTranslation } from "@/i18n";
import { dateOfKey, yearOfDay, type ReadingRecord } from "../lib/reading-record";
import { shortTitles } from "../lib/short-title";

export type BookWords = {
  /** Its title, short where that is enough to tell it from the others. */
  name: (bookId: string) => string;
  /** How far the reader is with it: the day it was finished, or the share read. */
  state: (bookId: string) => string;
};

/** What the stats page calls a book, and how it says where the reader is with it. */
export function useBookWords(record: ReadingRecord): BookWords {
  const { t } = useTranslation("stats");
  const titles = useMemo(() => shortTitles(record.books.values()), [record]);
  return useMemo(
    () => ({
      name: (bookId) => titles.get(bookId) ?? "",
      state: (bookId) => {
        const day = record.finished.get(bookId);
        if (day) {
          const year = yearOfDay(day) === yearOfDay(record.today) ? undefined : "numeric";
          return t("state.finishedOn", {
            date: formatDate(dateOfKey(day), { year, month: "short", day: "numeric" }),
          });
        }
        const book = record.books.get(bookId);
        return !book || book.readingStatus === "finished"
          ? t("state.finished")
          : t("state.at", { percent: formatPercent(book.progressPercent) });
      },
    }),
    [record, titles, t],
  );
}
