import { cn } from "@read-aware/ui/cn";
import type { LibraryBook } from "../lib/library-types";

type Props = {
  book: Pick<LibraryBook, "title" | "coverUrl"> | undefined;
  className?: string;
};

/** The cover of a book named beside it, or without a picture the first letter of its title: too small for more. */
export function BookFace({ book, className }: Props) {
  return (
    <span aria-hidden="true" className={cn("block overflow-hidden bg-fill-strong", className)}>
      {book?.coverUrl ? (
        <img src={book.coverUrl} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
      ) : (
        book && (
          <span className="flex h-full items-center justify-center bg-fg/10 text-[0.55em] leading-none text-fg">
            {/[\p{L}\p{N}]/u.exec(book.title)?.[0]}
          </span>
        )
      )}
    </span>
  );
}
