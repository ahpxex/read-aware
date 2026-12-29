import { cn } from "@read-aware/ui/cn";
import type { LibraryBook } from "@/features/library";
import { BookCoverPlaceholder } from "@/features/shelf";

type Props = {
  /** Absent for a book removed since it was read: a blank cover. */
  book: LibraryBook | undefined;
  /** Too small to set a title on. */
  compact?: boolean;
  className?: string;
};

/** The cover of a book whose name is said beside it. */
export function BookFace({ book, compact = false, className }: Props) {
  return (
    <span aria-hidden="true" className={cn("block aspect-[2/3] overflow-hidden bg-fill-strong", className)}>
      {book?.coverUrl ? (
        <img src={book.coverUrl} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
      ) : (
        book && <BookCoverPlaceholder title={book.title} author={book.author} format={book.format} compact={compact} />
      )}
    </span>
  );
}
