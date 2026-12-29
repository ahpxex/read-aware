import type { KeyboardEvent } from "react";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import type { LibraryBook } from "@/features/library";
import { sentenceParts } from "../lib/book-sentence";
import type { BookWords } from "../hooks/useBookWords";
import type { ReadingRecord } from "../lib/reading-record";
import { FOCUS } from "./focus";

type Props = {
  /** With `BOOK` where a book goes. */
  children: string;
  bookIds: readonly string[];
  record: ReadingRecord;
  words: BookWords;
  /** Opens the book whose title is pressed; without it the titles are plain text. */
  onOpen?: (book: LibraryBook) => void;
};

/** A sentence that names books, each in the marks its language puts round a title. */
export function BookSentence({ children, bookIds, record, words, onOpen }: Props) {
  const { t } = useTranslation("stats");
  return sentenceParts(children, (title) => t("bookTitle", { title })).map((part, index) => {
    if ("text" in part) return part.text;
    const bookId = bookIds[part.book]!;
    const book = record.books.get(bookId);
    const title = (
      <>
        <span className={part.tightBefore ? "-ml-[0.42em]" : undefined}>{part.open}</span>
        {words.name(bookId)}
        <span className={part.tightAfter ? "-mr-[0.42em]" : undefined}>{part.close}</span>
      </>
    );
    if (!book || !onOpen) return <span key={index}>{title}</span>;
    const open = () => onOpen(book);
    return (
      // A long title breaks over lines as the words round it do, which a button cannot.
      <span
        key={index}
        role="link"
        tabIndex={0}
        onClick={open}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === "Enter") open();
        }}
        className={cn(
          "cursor-pointer rounded-mark text-fg decoration-1 underline-offset-[0.3em] hover:underline",
          FOCUS,
        )}
      >
        {title}
      </span>
    );
  });
}
