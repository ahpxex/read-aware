import { cn } from "@read-aware/ui/cn";
import { BookFace } from "@/features/library";
import { formatList } from "@/i18n";
import type { BookWords } from "../hooks/useBookWords";
import { totalMs, type DayReading, type ReadingRecord } from "../lib/reading-record";
import { spokenTime, spokenWeekday } from "../lib/words";
import { FOCUS } from "./focus";

type Props = {
  day: string;
  /** The books of the day, the longest read first; none for a day without. */
  readings: readonly DayReading[];
  record: ReadingRecord;
  words: BookWords;
  pointedAt: boolean;
  onPoint: () => void;
  onPick: () => void;
};

/** A day of the month: its number, and beside it the covers of what was read. */
export function CalendarDay({ day, readings, record, words, pointedAt, onPoint, onPick }: Props) {
  const today = day === record.today ? "date" : undefined;
  const number = (
    <span
      className={cn(
        "w-4 font-serif text-label leading-4 tabular-nums",
        readings.length || pointedAt || today ? "text-fg" : "text-fg-subtle",
        pointedAt && "underline underline-offset-4",
      )}
    >
      {Number(day.slice(-2))}
    </span>
  );
  const layout = "flex items-start gap-1.5 text-left max-sm:flex-col max-sm:gap-1";
  const [longest, second] = readings;
  if (!longest)
    return (
      <div aria-current={today} onPointerEnter={onPoint} className={layout}>
        {number}
        <span className="block h-[3.25rem] w-9" />
      </div>
    );
  return (
    // oxlint-disable-next-line react/forbid-elements -- a day drawn as the covers read on it
    <button
      type="button"
      aria-label={[
        spokenWeekday(day),
        spokenTime(totalMs(readings)),
        formatList(readings.map(({ bookId }) => words.name(bookId))),
      ].join(", ")}
      aria-current={today}
      onPointerEnter={onPoint}
      onFocus={onPoint}
      onClick={onPick}
      className={cn("rounded-fine", layout, FOCUS)}
    >
      {number}
      {/* The covers draw what the day's name says, titles of books without a picture included. */}
      <span aria-hidden="true" className="relative block h-[3.25rem] w-9">
        {/* The day's other book lies behind the one read longer. */}
        {second && (
          <BookFace book={record.books.get(second.bookId)} className="absolute top-0 right-0 h-12 w-8 rounded-fine" />
        )}
        <BookFace
          book={record.books.get(longest.bookId)}
          className={cn(
            "absolute bottom-0 left-0 h-12 w-8 rounded-fine font-serif text-2xl",
            second && "shadow-[0_0_0_1.5px_var(--ra-main-surface-color)]",
          )}
        />
      </span>
    </button>
  );
}
