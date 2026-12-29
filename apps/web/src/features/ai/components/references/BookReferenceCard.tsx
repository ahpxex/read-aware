/**
 * A shelf book shown as a card inside an assistant reply. Renders from the
 * persisted snapshot immediately; cover, author and progress upgrade in place
 * once the shelf hydrates. Clicking opens the book in the reader (dispatched
 * via openBookRequestAtom — the reader session lives far up the tree in App).
 */
import { useSetAtom } from "jotai";
import { Progress } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { formatPercent, useTranslation } from "@/i18n";
import type { LibraryBook } from "@/features/library/lib/library-types";
import { BookCoverPlaceholder } from "@/features/shelf/components/BookCoverPlaceholder";
import type { ChatBookReference } from "@/features/ai/lib/chat-types";
import { openBookRequestAtom } from "@/features/ai/state/chat-intent";

export function BookReferenceCard({
  reference,
  book,
}: {
  reference: ChatBookReference;
  /** Hydrated shelf record; null = still loading, undefined = off the shelf. */
  book: LibraryBook | null | undefined;
}) {
  const { t } = useTranslation("ai");
  const dispatchOpen = useSetAtom(openBookRequestAtom);
  const title = book?.title ?? reference.title;
  const author = book?.author ?? reference.author;
  const missing = book === undefined;

  const body = (
    <>
      {/* Off the shelf, only the cover fades: the "missing" line says why, and
          text stays at full contrast. The title is beside the cover, so a
          screen reader skips the picture. */}
      <div
        aria-hidden="true"
        className={cn("h-16 w-11 shrink-0 overflow-hidden rounded-mark shadow-sm", missing && "opacity-70")}
      >
        {book?.coverUrl ? (
          <img src={book.coverUrl} alt="" className="h-full w-full object-cover" />
        ) : (
          <BookCoverPlaceholder title={title} author={author} format={book?.format} compact />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <span className="block truncate font-serif text-sm font-medium text-fg">{title}</span>
        {author && <span className="mt-0.5 block truncate font-sans text-caption text-fg-muted">{author}</span>}
        {missing ? (
          <span className="mt-0.5 block font-sans text-caption text-fg-subtle">{t("chat.references.missingBook")}</span>
        ) : book && book.progressPercent > 0 ? (
          <div className="mt-1.5 flex items-center gap-2">
            <Progress value={book.progressPercent} size="sm" className="w-24" />
            <span className="font-sans text-eyebrow tabular-nums text-fg-muted">
              {formatPercent(book.progressPercent)}
            </span>
          </div>
        ) : null}
      </div>
    </>
  );

  if (missing) {
    return (
      <div className="flex w-full items-center gap-3 rounded-surface border border-border px-2.5 py-2">{body}</div>
    );
  }

  return (
    // The card's own text names the button, so what is read out is what is seen.
    // oxlint-disable-next-line react/forbid-elements -- clickable book reference card
    <button
      type="button"
      onClick={() => dispatchOpen({ id: crypto.randomUUID(), bookId: reference.bookId })}
      aria-description={t("chat.references.openBook", { title })}
      className="flex w-full items-center gap-3 rounded-surface border border-border px-2.5 py-2 text-left transition-colors hover:bg-fill focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
    >
      {body}
    </button>
  );
}
