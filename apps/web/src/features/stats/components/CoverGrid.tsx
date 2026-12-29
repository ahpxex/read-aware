import { useId } from "react";
import { cn } from "@read-aware/ui/cn";
import type { BookWords } from "../hooks/useBookWords";
import type { BookReading, ReadingRecord } from "../lib/reading-record";
import { BookFace } from "./BookFace";

type Props = {
  title: string;
  readings: readonly BookReading[];
  record: ReadingRecord;
  words: BookWords;
  picked: string | null;
  onPick: (bookId: string) => void;
};

/** The covers of some of the year's books; one picked is followed through the piles. */
export function CoverGrid({ title, readings, record, words, picked, onPick }: Props) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="mt-14">
      <h3 id={heading} className="text-base font-semibold text-fg">
        {title}
      </h3>
      <ul className="mt-4 grid grid-cols-4 gap-x-4 gap-y-6 sm:grid-cols-6 sm:gap-x-6 lg:grid-cols-8">
        {readings.map(({ bookId }) => (
          <li key={bookId}>
            {/* oxlint-disable-next-line react/forbid-elements -- a cover with its title, picked as one */}
            <button
              type="button"
              aria-pressed={picked === bookId}
              onClick={() => onPick(bookId)}
              className="block w-full rounded-mark text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg focus-visible:ring-offset-4 focus-visible:ring-offset-paper"
            >
              <BookFace book={record.books.get(bookId)} className="rounded-mark" />
              <span
                className={cn(
                  "mt-2 line-clamp-2 text-label leading-5 text-fg",
                  picked === bookId && "underline underline-offset-4",
                )}
              >
                {words.name(bookId)}
              </span>{" "}
              <span className="block text-caption text-fg-muted tabular-nums">{words.state(bookId)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
