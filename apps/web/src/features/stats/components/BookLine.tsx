import { Fragment } from "react";
import type { LibraryBook } from "@/features/library";
import { BookFace } from "./BookFace";

type Props = {
  book: LibraryBook | undefined;
  name: string;
  /** What was read of it, and where the reader is with it. */
  lines: readonly (string | null)[];
  onOpen: (book: LibraryBook) => void;
};

/** A book with its cover, which opens it. */
export function BookLine({ book, name, lines, onOpen }: Props) {
  const content = (
    <>
      <BookFace book={book} compact className="w-11 shrink-0 rounded-mark" />
      <span className="min-w-0 pt-0.5">
        <span className="line-clamp-2 font-serif text-base leading-6 text-fg">{name}</span>
        {lines.map(
          (line) =>
            line && (
              <Fragment key={line}>
                {" "}
                <span className="block text-label text-fg-muted tabular-nums">{line}</span>
              </Fragment>
            ),
        )}
      </span>
    </>
  );
  const row = "flex w-full items-start gap-3.5 text-left";
  if (!book) return <div className={row}>{content}</div>;
  return (
    // oxlint-disable-next-line react/forbid-elements -- a cover with its book's lines, opened as one
    <button
      type="button"
      onClick={() => onOpen(book)}
      className={`${row} rounded-mark focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg focus-visible:ring-offset-4 focus-visible:ring-offset-paper`}
    >
      {content}
    </button>
  );
}
