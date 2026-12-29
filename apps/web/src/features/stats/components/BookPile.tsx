import { cn } from "@read-aware/ui/cn";
import { formatRoughDuration } from "@/i18n";
import { coverSurface } from "@/features/shelf";
import type { BookWords } from "../hooks/useBookWords";
import type { SpineColor } from "../lib/cover-color";
import type { Volume } from "../lib/piles";
import type { ReadingRecord } from "../lib/reading-record";
import { spineTitle, spineTitleSize, wrapsOnSpine } from "../lib/spine-title";

/** From these heights a spine has room for one line of its title, and for two. */
const ONE_LINE = 14;
const TWO_LINES = 25;

type Props = {
  /** From the ground up. */
  volumes: readonly Volume[];
  /** What the highest pile of the year takes, in px. */
  height: number;
  record: ReadingRecord;
  words: BookWords;
  colors: ReadonlyMap<string, SpineColor>;
  /** The book followed through the year; the others step back. */
  picked: string | null;
  onPick: (bookId: string) => void;
};

/** The books of a month, lying on each other. */
export function BookPile({ volumes, height, record, words, colors, picked, onPick }: Props) {
  return (
    <div className="mt-auto flex flex-col-reverse items-center gap-px px-1.5 pt-6" style={{ height: height + 24 }}>
      {volumes.map((volume) => {
        const { bookId, part } = volume;
        const book = record.books.get(bookId);
        const color = colors.get(bookId);
        // Behind the book followed: its place and its color, without a title nobody could read.
        const behind = picked !== null && picked !== bookId;
        const title = book && spineTitle(book.title);
        const plain = book && !book.coverUrl ? coverSurface(book.title) : null;
        return (
          // oxlint-disable-next-line react/forbid-elements -- a book's spine in a pile
          <button
            key={volume.key}
            type="button"
            // A set of volumes is one book: its first is what a keyboard and a screen reader find.
            tabIndex={part ? -1 : undefined}
            aria-hidden={part ? true : undefined}
            aria-label={`${words.name(bookId)}, ${formatRoughDuration(volume.ms)}`}
            aria-pressed={picked === bookId}
            onClick={() => onPick(bookId)}
            className={cn(
              "flex shrink-0 items-center justify-center overflow-hidden rounded-fine px-[3px] text-center transition-[opacity,background-color] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg",
              // The edge of a cover as light, or as dark, as the page it lies on.
              "shadow-[inset_0_0_0_1px_color-mix(in_srgb,currentColor_14%,transparent)]",
              plain ? cn(plain.bg, plain.title) : "bg-fill-strong text-fg",
              behind && "opacity-20",
            )}
            style={{
              height: volume.height,
              width: `${volume.width}%`,
              transform: `translateX(${volume.slip}px)`,
              ...(color && { backgroundColor: color.background, color: color.ink }),
            }}
          >
            {title && !behind && volume.height >= ONE_LINE && (
              <span aria-hidden="true" className="@container block w-full">
                <span
                  className={cn(
                    "font-serif leading-[1.1] break-words",
                    volume.height >= TWO_LINES && wrapsOnSpine(title)
                      ? "line-clamp-2 text-balance"
                      : "line-clamp-1 break-all",
                  )}
                  style={{ fontSize: spineTitleSize(title) }}
                >
                  {title}
                </span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
