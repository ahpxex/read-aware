import { Fragment } from "react";
import { cn } from "@read-aware/ui/cn";
import type { LibraryBook } from "@/features/library";
import { BookFace } from "./BookFace";
import { FOCUS } from "./focus";

type Props = {
  book: LibraryBook;
  name: string;
  /** What was read of it, and where the reader is with it. */
  lines: readonly (string | null)[];
  small?: boolean;
  onOpen: (book: LibraryBook) => void;
};

/** A book with its cover, which opens it. */
export function BookLine({ book, name, lines, small = false, onOpen }: Props) {
  return (
    // oxlint-disable-next-line react/forbid-elements -- a cover with its book's lines, opened as one
    <button
      type="button"
      onClick={() => onOpen(book)}
      className={cn("flex w-full min-w-0 items-center rounded-mark text-left", small ? "gap-3" : "gap-3.5", FOCUS)}
    >
      <BookFace
        book={book}
        className={cn("shrink-0 rounded-fine font-serif text-2xl", small ? "h-12 w-8" : "h-[3.75rem] w-10")}
      />
      <span className="min-w-0">
        <span className={cn("block truncate font-serif text-fg", small ? "text-sm leading-5" : "text-base leading-6")}>
          {name}
        </span>
        {lines.map(
          (line) =>
            line && (
              <Fragment key={line}>
                {" "}
                <span className="block text-caption leading-[1.125rem] text-fg-muted tabular-nums">{line}</span>
              </Fragment>
            ),
        )}
      </span>
    </button>
  );
}
