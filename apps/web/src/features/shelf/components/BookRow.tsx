import { memo, useState } from "react";
import { Check, DotsThreeVertical, Export, Info, Star, Trash } from "@phosphor-icons/react";
import { DropdownMenu, IconButton, Progress, Spinner } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { formatPercent, useTranslation } from "@/i18n";
import type { BookMetadataPatch, LibraryBook } from "@/features/library/lib/library-types";
import { canExportBook } from "@/features/library";
import { useBookDropTarget } from "../hooks/useBookDropTarget";
import { useBookMenuItems } from "../hooks/useBookMenuItems";
import { useLongPress } from "../hooks/useLongPress";
import { mergeDropMembers, setBookDragPayload } from "../lib/book-drag";
import { BookCoverPlaceholder } from "./BookCoverPlaceholder";
import { BookDetailsDialog, BookRemoveDialog } from "./BookDialogs";
import { PluginContextMenu } from "@/features/plugins/components/PluginContextMenu";

type BookRowProps = {
  book: LibraryBook;
  /** What plugins say of the book, after its author. */
  words?: string;
  selecting?: boolean;
  selected?: boolean;
  // The callbacks take the book, so the shelf hands every card the same
  // functions and an unchanged card is not rendered again (see memo below).
  onClick?: (book: LibraryBook) => void;
  onRemove?: (book: LibraryBook) => void;
  onToggleStar?: (book: LibraryBook) => void;
  /** Export the book's original file; absent where the platform cannot. */
  onExport?: (book: LibraryBook) => void;
  onUpdateMetadata?: (book: LibraryBook, patch: BookMetadataPatch) => void;
  onToggleSelect?: (book: LibraryBook) => void;
  /**
   * Ids this row drags (selection-aware — a selected row drags the whole
   * selection). Absence leaves the row non-draggable.
   */
  getDragIds?: (book: LibraryBook) => string[];
  /**
   * Books dragged from the shelf were dropped on this row, to gather them
   * with it in a new collection: receives the members, this book first.
   * Absence leaves the row no drop target; a drag carrying this book is refused.
   */
  onDropBooks?: (memberIds: string[]) => void;
  /** Pick a collection for this book (its action menu's "Add to collection…"). */
  onAddToCollection?: (book: LibraryBook) => void;
  /** Enter selection mode with this book chosen (its action menu's "Select"). */
  onStartSelection?: (book: LibraryBook) => void;
  /** This book is being opened: show a quiet spinner over the thumbnail. */
  opening?: boolean;
  className?: string;
};

export const BookRow = memo(function BookRow({
  book,
  words,
  selecting = false,
  selected = false,
  onClick,
  onRemove,
  onToggleStar,
  onExport,
  onUpdateMetadata,
  onToggleSelect,
  getDragIds,
  onDropBooks,
  onAddToCollection,
  onStartSelection,
  opening = false,
  className,
}: BookRowProps) {
  const { t } = useTranslation("shelf");
  const [infoOpen, setInfoOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  // The row's action menu, as on a cover: a long press on touch, a right
  // click with a mouse (mouse input never triggers the long press).
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => {
    if (!selecting) setMenuOpen(true);
  });
  const { items: menuItems } = useBookMenuItems(book, {
    onToggleStar,
    onExport,
    onAddToCollection,
    onStartSelection,
    openInfo: () => setInfoOpen(true),
    openRemove: () => setRemoveOpen(true),
  });
  const { over: dropOver, dropProps } = useBookDropTarget(
    onDropBooks &&
      ((ids) => {
        const members = mergeDropMembers(book.id, ids);
        if (members) onDropBooks(members);
      }),
    (ids) => mergeDropMembers(book.id, ids) !== null,
  );

  return (
    <div
      {...dropProps}
      className={cn(
        // The cover stands on the page's edge; the row's fill reaches a little past it.
        "group relative -mx-2 flex items-center gap-4 rounded-control px-2 py-2 transition-colors",
        selected ? "bg-fg/[0.06]" : "hover:bg-fg/5",
        // The same treatment a collection row takes as a drop target.
        dropOver && "bg-fg/5 ring-1 ring-fg",
        className,
      )}
    >
      {/* oxlint-disable-next-line react/forbid-elements -- book list row with drag and selection */}
      <button
        type="button"
        onContextMenu={(event) => {
          if (selecting) return;
          event.preventDefault();
          setMenuOpen(true);
        }}
        onClick={() => (selecting ? onToggleSelect : onClick)?.(book)}
        aria-pressed={selecting ? selected : undefined}
        className="flex min-w-0 flex-1 items-center gap-4 text-left focus-ring rounded-control"
        draggable={Boolean(getDragIds)}
        onDragStart={(event) => {
          const ids = getDragIds?.(book);
          if (!ids || ids.length === 0) {
            event.preventDefault();
            return;
          }
          setBookDragPayload(event.dataTransfer, ids);
          event.dataTransfer.effectAllowed = "move";
        }}
        {...longPress}
      >
        {selecting && (
          <span
            className={cn(
              "flex h-5 w-5 shrink-0 items-center justify-center rounded-mark border",
              selected ? "border-fg bg-fg text-inverse-fg" : "border-border-strong text-transparent",
            )}
            aria-hidden="true"
          >
            <Check size={12} weight="bold" />
          </span>
        )}
        <div className="relative h-16 w-11 shrink-0 overflow-hidden rounded-mark shadow-sm">
          {book.coverUrl ? (
            // draggable=false: the row is the drag source, and a default image
            // drag would carry "Files" and read as an OS drop to the importer.
            <img src={book.coverUrl} alt="" draggable={false} className="h-full w-full object-cover" />
          ) : (
            <BookCoverPlaceholder title={book.title} author={book.author} format={book.format} compact />
          )}
          {/* Opening feedback while the shelf holds over the mounting reader. */}
          {opening && (
            <span
              className="ra-motion-fade-in absolute inset-0 flex items-center justify-center bg-paper/60"
              style={{ animationDelay: "150ms", animationFillMode: "backwards" }}
            >
              <Spinner size="sm" className="text-fg" />
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="min-w-0 truncate font-serif text-sm font-medium text-fg">{book.title}</span>
            {/* The mark itself; the star button beside the row says it where there is one. */}
            {book.starred && (
              <Star
                size={12}
                weight="fill"
                aria-hidden="true"
                className="hidden shrink-0 text-fg-muted pointer-coarse:block"
              />
            )}
          </span>
          <span className="mt-0.5 block truncate font-sans text-label text-fg-muted">
            {[book.author, words].filter(Boolean).join(" · ")}
          </span>
        </div>
        <div className="hidden w-40 shrink-0 sm:block">
          {book.progressPercent > 0 ? (
            <div className="flex items-center gap-2">
              <Progress value={book.progressPercent} size="sm" className="flex-1" />
              <span className="w-9 shrink-0 text-right font-sans text-eyebrow tabular-nums text-fg-muted">
                {formatPercent(book.progressPercent)}
              </span>
            </div>
          ) : (
            <span className="font-sans text-eyebrow text-fg-subtle">
              {book.readingStatus === "finished" ? t("status.finished") : t("status.notStarted")}
            </span>
          )}
        </div>
      </button>

      {/* A fingertip needs more room than these leave the title of a book: on
          touch one button opens the row's menu, which holds them all. */}
      {!selecting && (
        <DropdownMenu
          align="right"
          className="hidden shrink-0 pointer-coarse:inline-flex"
          triggerLabel={t("book.actions", { title: book.title })}
          triggerClassName="-mr-2.25 h-9 w-9 items-center justify-center rounded-control text-fg-muted focus-ring"
          trigger={<DotsThreeVertical size={18} weight="bold" aria-hidden="true" />}
          items={menuItems}
        />
      )}
      {!selecting && (
        <div className="flex shrink-0 items-center gap-1 pointer-coarse:hidden">
          <PluginContextMenu input={{ surface: "book", book }} />
          <IconButton
            label={book.starred ? t("book.unstar", { title: book.title }) : t("book.star", { title: book.title })}
            size="sm"
            aria-pressed={book.starred ?? false}
            onClick={() => onToggleStar?.(book)}
            className={cn(
              "transition-opacity",
              book.starred
                ? "text-fg opacity-100"
                : "text-fg-muted opacity-0 hover:text-fg group-hover:opacity-100 group-focus-within:opacity-100",
            )}
            icon={<Star size={16} weight={book.starred ? "fill" : "regular"} aria-hidden="true" />}
          />
          <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
            <IconButton
              label={t("book.info", { title: book.title })}
              size="sm"
              onClick={() => setInfoOpen(true)}
              icon={<Info size={16} weight="regular" aria-hidden="true" />}
            />
            {onExport && canExportBook(book) && (
              <IconButton
                label={t("book.export", { title: book.title })}
                size="sm"
                onClick={() => onExport(book)}
                icon={<Export size={16} weight="regular" aria-hidden="true" />}
              />
            )}
            <IconButton
              label={t("book.remove", { title: book.title })}
              size="sm"
              onClick={() => setRemoveOpen(true)}
              className="hover:text-danger"
              icon={<Trash size={16} weight="regular" aria-hidden="true" />}
            />
          </div>
        </div>
      )}

      {/* The action menu opens just below the row. */}
      {!selecting && (
        <div className="absolute inset-x-2 bottom-0">
          <DropdownMenu align="left" className="block" open={menuOpen} onOpenChange={setMenuOpen} items={menuItems} />
        </div>
      )}

      <BookDetailsDialog
        book={book}
        open={infoOpen}
        onClose={() => setInfoOpen(false)}
        onUpdateMetadata={onUpdateMetadata && ((patch) => onUpdateMetadata(book, patch))}
      />
      <BookRemoveDialog
        book={book}
        open={removeOpen}
        onClose={() => setRemoveOpen(false)}
        onConfirm={() => {
          setRemoveOpen(false);
          onRemove?.(book);
        }}
      />
    </div>
  );
});
