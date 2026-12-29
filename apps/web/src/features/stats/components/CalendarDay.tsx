import { cn } from "@read-aware/ui/cn";
import { formatDate, formatList } from "@/i18n";
import { formatReadingDuration } from "@/features/reader";
import { dateOfKey, totalMs, type BookReading, type ReadingRecord } from "../lib/reading-record";
import type { BookWords } from "../hooks/useBookWords";
import { BookFace } from "./BookFace";

type Props = {
  day: string;
  /** The books of the day, the longest read first; none for a day without. */
  readings: readonly BookReading[];
  record: ReadingRecord;
  words: BookWords;
  picked: boolean;
  /** Another day is picked, and this one steps back. */
  dimmed: boolean;
  onPick: () => void;
};

/** A day of the month: its number, and the covers of what was read. */
export function CalendarDay({ day, readings, record, words, picked, dimmed, onPick }: Props) {
  const number = (
    <span
      className={cn(
        "inline-block text-eyebrow tabular-nums",
        picked
          ? "font-semibold text-fg underline underline-offset-4"
          : day === record.today
            ? "font-semibold text-fg"
            : readings.length
              ? "text-fg-muted"
              : "text-fg-subtle",
      )}
    >
      {Number(day.slice(-2))}
    </span>
  );
  const [longest, second] = readings;
  if (!longest)
    return (
      <div aria-current={day === record.today ? "date" : undefined}>
        {number}
        <span className="mt-1 block aspect-[2/3]" />
      </div>
    );
  const label = [
    formatDate(dateOfKey(day), { weekday: "long", month: "long", day: "numeric" }),
    formatReadingDuration(totalMs(readings)),
    formatList(readings.map(({ bookId }) => words.name(bookId))),
  ].join(", ");
  return (
    // oxlint-disable-next-line react/forbid-elements -- a day drawn as the covers read on it
    <button
      type="button"
      aria-label={label}
      aria-pressed={picked}
      aria-current={day === record.today ? "date" : undefined}
      onClick={onPick}
      className="block w-full rounded-fine text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
    >
      {number}
      {/* The covers draw what the day's name says, titles of books without one included. */}
      <span
        aria-hidden="true"
        className={cn("relative mt-1 block aspect-[2/3] transition-opacity", dimmed && "opacity-30")}
      >
        {/* The day's other book lies under the one read longer. */}
        {second && (
          <BookFace
            book={record.books.get(second.bookId)}
            compact
            className="absolute top-0 right-0 w-[88%] rounded-fine"
          />
        )}
        <BookFace
          book={record.books.get(longest.bookId)}
          compact
          className={cn(
            "absolute bottom-0 left-0 rounded-fine",
            second ? "w-[88%] shadow-[0_0_0_1.5px_var(--ra-main-surface-color)]" : "w-full",
          )}
        />
      </span>
    </button>
  );
}
