import type { ComponentProps } from "react";
import { CheckCircle, Export, FolderPlus, Info, Star, Trash } from "@phosphor-icons/react";
import type { DropdownMenu } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { canExportBook, type LibraryBook } from "@/features/library";
import { usePluginContextItems } from "@/features/plugins";

type BookMenuItem = ComponentProps<typeof DropdownMenu>["items"][number];

type BookMenuActions = {
  onToggleStar?: (book: LibraryBook) => void;
  /** Export the book's original file; absent where the platform cannot. */
  onExport?: (book: LibraryBook) => void;
  /** Pick a collection for this book; absent, the entry is not offered. */
  onAddToCollection?: (book: LibraryBook) => void;
  /** Enter selection mode with this book chosen; absent, the entry is not offered. */
  onStartSelection?: (book: LibraryBook) => void;
  /** The card's own dialogs. */
  openInfo: () => void;
  openRemove: () => void;
};

/**
 * A book's action menu — the one a long press (touch) or a right click opens
 * on its card or row: star, info, collect, select, export, remove, then the
 * plugins' book actions. `pluginCount` tells the card whether plugins added any.
 */
export function useBookMenuItems(
  book: LibraryBook,
  { onToggleStar, onExport, onAddToCollection, onStartSelection, openInfo, openRemove }: BookMenuActions,
): { items: BookMenuItem[]; pluginCount: number } {
  const { t } = useTranslation("shelf");
  const pluginItems = usePluginContextItems({ surface: "book", book });

  const items: BookMenuItem[] = [
    {
      label: book.starred ? t("book.menu.unstar") : t("book.menu.star"),
      icon: <Star size={14} weight={book.starred ? "fill" : "regular"} aria-hidden="true" />,
      onClick: () => onToggleStar?.(book),
    },
    {
      label: t("book.menu.info"),
      icon: <Info size={14} weight="regular" aria-hidden="true" />,
      onClick: openInfo,
    },
    ...(onAddToCollection
      ? [
          {
            label: t("book.menu.addToCollection"),
            icon: <FolderPlus size={14} weight="regular" aria-hidden="true" />,
            onClick: () => onAddToCollection(book),
          },
        ]
      : []),
    ...(onStartSelection
      ? [
          {
            label: t("book.menu.select"),
            icon: <CheckCircle size={14} weight="regular" aria-hidden="true" />,
            onClick: () => onStartSelection(book),
          },
        ]
      : []),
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
      onClick: openRemove,
      destructive: true,
    },
    ...pluginItems,
  ];

  return { items, pluginCount: pluginItems.length };
}
