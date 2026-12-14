import { memo, useState } from "react";
import { Check, DotsThreeVertical, Export, Info, Star, Trash } from "@phosphor-icons/react";
import { DropdownMenu, IconButton, Progress, Spinner } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { formatPercent, useTranslation } from "../../../i18n";
import type { BookMetadataPatch, LibraryBook } from "../../library/lib/library-types";
import { canExportBook } from "../../library";
import { useLongPress } from "../hooks/useLongPress";
import { useBookDropTarget } from "../hooks/useBookDropTarget";
import { mergeDropMembers, setBookDragPayload } from "../lib/book-drag";
import { BookCoverPlaceholder } from "./BookCoverPlaceholder";
import { BookDetailsDialog, BookRemoveDialog } from "./BookDialogs";
import { usePluginContextItems } from "../../plugins/hooks/usePluginContextItems";

type BookCoverProps = {
  book: LibraryBook;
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
   * Ids this card drags (selection-aware — a selected card drags the whole
   * selection). Absence leaves the card non-draggable.
   */
  getDragIds?: (book: LibraryBook) => string[];
  /**
   * Books dragged from the shelf were dropped on this card, to gather them
   * with it in a new collection: receives the members, this book first.
   * Absence leaves the card no drop target; a drag carrying this book is refused.
   */
  onDropBooks?: (memberIds: string[]) => void;
  /** This book is being opened: show a quiet spinner over the cover. */
  opening?: boolean;
  className?: string;
};

export const BookCover = memo(function BookCover({
  book,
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
  opening = false,
  className,
}: BookCoverProps) {
  const { t } = useTranslation("shelf");
  const { t: tp } = useTranslation("plugins");
  const pluginItems = usePluginContextItems({ surface: "book", book });
  const [infoOpen, setInfoOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const { over: dropOver, dropProps } = useBookDropTarget(
    onDropBooks &&
      ((ids) => {
        const members = mergeDropMembers(book.id, ids);
        if (members) onDropBooks(members);
      }),
    (ids) => mergeDropMembers(book.id, ids) !== null,
  );
  // Touch: no hover to reveal the action overlay, so a long press opens the
  // same actions as a floating menu instead (mouse input never triggers it).
  const [menuOpen, setMenuOpen] = useState(false);
  const longPress = useLongPress(() => {
    if (!selecting) setMenuOpen(true);
  });

  return (
    // The drop handlers sit on the whole card, so crossing the hover overlay's
    // buttons mid-drag nets out instead of dropping the highlight.
    <div
      {...dropProps}
      className={cn(
        "group relative flex w-full max-w-32 justify-self-start flex-col text-left sm:max-w-36 lg:max-w-44",
        className,
      )}
    >
      {/* oxlint-disable-next-line react/forbid-elements -- book cover card with drag, context menu and selection */}
      <button
        type="button"
        onContextMenu={(event) => {
          if (selecting) return;
          event.preventDefault();
          setMenuOpen(true);
        }}
        onClick={() => (selecting ? onToggleSelect : onClick)?.(book)}
        aria-pressed={selecting ? selected : undefined}
        className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg focus-visible:ring-offset-2 focus-visible:ring-offset-fill"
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
        {/* Hover shadow is a pointer-fine affordance; on touch a tap's focus
            would pin it on, so gate both reveals behind a fine pointer. */}
        <div
          className={cn(
            "relative aspect-[2/3] w-full overflow-hidden rounded-mark transition-shadow pointer-fine:group-hover:shadow-md pointer-fine:group-focus-within:shadow-md",
            // The same ring a collection takes as a drop target.
            dropOver && "ring-2 ring-fg",
          )}
        >
          {book.coverUrl ? (
            <img
              src={book.coverUrl}
              alt={t("book.cover", { title: book.title })}
              // The card is the drag source; a default image drag would carry
              // "Files" and read as an OS drop to the import listener.
              draggable={false}
              className="h-full w-full object-cover"
            />
          ) : (
            <BookCoverPlaceholder title={book.title} author={book.author} format={book.format} />
          )}
          {/* Dim unselected covers in selection mode so the chosen ones stand out. */}
          {selecting && (
            <div
              className={cn("absolute inset-0 transition-colors", selected ? "bg-transparent" : "bg-stone-950/35")}
              aria-hidden="true"
            />
          )}
          {/* Opening feedback while the shelf holds over the mounting reader.
              The delayed fade keeps fast opens spinner-free. */}
          {opening && (
            <span
              className="ra-motion-fade-in absolute inset-0 flex items-center justify-center bg-paper/60"
              style={{ animationDelay: "150ms", animationFillMode: "backwards" }}
            >
              <Spinner size="sm" className="text-fg" />
            </span>
          )}
        </div>
      </button>

      {/* Hover detail + actions, suppressed while selecting (the card toggles
          instead). Fine pointers only: on touch a tap's lingering focus would
          flash the overlay, and the long-press menu covers these actions. */}
      {!selecting && (
        <div className="pointer-events-none absolute inset-0 hidden flex-col justify-between rounded-mark bg-stone-950/0 p-3 opacity-0 transition-all pointer-fine:flex pointer-fine:group-hover:bg-stone-950/80 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:bg-stone-950/80 pointer-fine:group-focus-within:opacity-100">
          <div className="min-w-0">
            <span className="block text-left font-serif text-sm leading-tight font-medium break-words text-white/95">
              {book.title}
            </span>
            <span className="mt-1 block truncate text-left font-sans text-[11px] text-white/70">{book.author}</span>
          </div>

          <div className="space-y-2">
            <div className="pointer-events-auto flex justify-end gap-1">
              <IconButton
                label={book.starred ? t("book.unstar", { title: book.title }) : t("book.star", { title: book.title })}
                size="sm"
                aria-pressed={book.starred ?? false}
                onClick={() => onToggleStar?.(book)}
                className="text-white/70 hover:text-white focus-visible:ring-white"
                icon={<Star size={14} weight={book.starred ? "fill" : "regular"} aria-hidden="true" />}
              />
              <IconButton
                label={t("book.info", { title: book.title })}
                size="sm"
                onClick={() => setInfoOpen(true)}
                className="text-white/70 hover:text-white focus-visible:ring-white"
                icon={<Info size={14} weight="regular" aria-hidden="true" />}
              />
              <IconButton
                label={pluginItems.length ? tp("menu.actions") : t("book.remove", { title: book.title })}
                size="sm"
                onClick={() => (pluginItems.length ? setMenuOpen(true) : setRemoveOpen(true))}
                className={cn(
                  "text-white/70 focus-visible:ring-white",
                  pluginItems.length ? "hover:text-white" : "hover:text-red-400",
                )}
                icon={
                  pluginItems.length ? (
                    <DotsThreeVertical size={16} aria-hidden="true" />
                  ) : (
                    <Trash size={14} weight="regular" aria-hidden="true" />
                  )
                }
              />
            </div>

            {book.progressPercent > 0 && (
              <div>
                <Progress
                  value={book.progressPercent}
                  size="sm"
                  className="[&_[role='progressbar']]:bg-white/35 [&_[role='progressbar']>div]:bg-white"
                />
                <span className="mt-1 block font-sans text-[11px] tabular-nums text-white/75">
                  {formatPercent(book.progressPercent)}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Touch: long-pressing the cover opens the same actions as a floating
          menu, anchored to the cover's top edge. */}
      {!selecting && (
        <div className="absolute inset-x-2 top-10">
          <DropdownMenu
            align="left"
            className="block"
            open={menuOpen}
            onOpenChange={setMenuOpen}
            items={[
              {
                label: book.starred ? t("book.menu.unstar") : t("book.menu.star"),
                icon: <Star size={14} weight={book.starred ? "fill" : "regular"} aria-hidden="true" />,
                onClick: () => onToggleStar?.(book),
              },
              {
                label: t("book.menu.info"),
                icon: <Info size={14} weight="regular" aria-hidden="true" />,
                onClick: () => setInfoOpen(true),
              },
              // Only a book whose file is on this device has one to export.
              ...(onExport && canExportBook(book)
                ? [
                    {
                      label: t("book.menu.export"),
                      icon: <Export size={14} weight="regular" aria-hidden="true" />,
                      onClick: () => onExport(book),
                    },
                  ]
                : []),
              {
                label: t("book.menu.remove"),
                icon: <Trash size={14} weight="regular" aria-hidden="true" />,
                onClick: () => setRemoveOpen(true),
                destructive: true,
              },
              ...pluginItems,
            ]}
          />
        </div>
      )}

      {/* Selection checkbox, or the persistent star badge when not selecting. */}
      {selecting ? (
        <div
          className={cn(
            "pointer-events-none absolute left-2 top-2 flex h-5 w-5 items-center justify-center rounded-full transition-colors",
            selected ? "bg-fg text-inverse-fg shadow-sm" : "border border-white/90 bg-stone-950/30 text-transparent",
          )}
          aria-hidden="true"
        >
          <Check size={12} weight="bold" />
        </div>
      ) : (
        book.starred && (
          <div
            className="pointer-events-none absolute left-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-stone-950/55 text-white"
            aria-hidden="true"
          >
            <Star size={11} weight="fill" />
          </div>
        )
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
