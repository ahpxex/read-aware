import { useState } from "react";
import { createPortal } from "react-dom";
import { DotsThree, Export, FolderPlus, PencilSimple, Trash } from "@phosphor-icons/react";
import { Button, DropdownMenu, IconButton, iconButtonClassName, Spinner, Tooltip } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { canExportBook } from "@/features/library";
import { usePluginContextItems } from "@/features/plugins";
import type { Collection, LibraryBook } from "@/features/library/lib/library-types";
import { AddToCollectionDialog } from "./AddToCollectionDialog";
import { BooksRemoveDialog } from "./BookDialogs";
import { BooksEditDialog } from "./BooksEditDialog";

type ShelfSelectionToolbarProps = {
  /** The selected books, edited together from here. */
  selected: LibraryBook[];
  count: number;
  total: number;
  collections: Collection[];
  onSelectAll: () => void;
  onClear: () => void;
  onAssignCollection: (collectionId: string | null) => void;
  onCreateCollection: (name: string) => Promise<Collection | null>;
  /** Performs the removal of the selected books (already-confirmed). */
  onRemove: () => void;
  /** The selected books were edited together. */
  onEdited: () => void;
  /** Export the selected books' original files into a folder; absent where the platform cannot. */
  onExport?: () => void;
  /** A bulk export is running. */
  exporting?: boolean;
  onDone: () => void;
};

/**
 * Batch-management bar for selection mode — a floating bar centered at the
 * bottom of the window. Rendered through a portal to `document.body` so its
 * `fixed` position resolves against the viewport rather than the shelf's
 * transformed (will-change) page-enter container. Holds the count,
 * select-all/clear, and the batch actions: edit, add to a collection, export
 * the original files, remove, and what plugins do with several books at once.
 */
export function ShelfSelectionToolbar({
  selected,
  count,
  total,
  collections,
  onSelectAll,
  onClear,
  onAssignCollection,
  onCreateCollection,
  onRemove,
  onEdited,
  onExport,
  exporting = false,
  onDone,
}: ShelfSelectionToolbarProps) {
  const { t } = useTranslation(["shelf", "plugins"]);
  const pluginItems = usePluginContextItems({ surface: "books", books: selected });
  const [removeOpen, setRemoveOpen] = useState(false);
  const [collectionOpen, setCollectionOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const allSelected = total > 0 && count === total;
  const disabled = count === 0;

  return createPortal(
    <div className="fixed bottom-[calc(1.5rem+var(--ra-safe-bottom))] left-1/2 z-40 w-max max-w-[calc(100vw-1.5rem)] -translate-x-1/2">
      {/* On a phone the words of most languages leave the actions no room beside
          them: the actions then take a line of their own, a fingertip below. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-3 sm:gap-x-1 rounded-surface border border-border bg-[var(--ra-main-surface-color)] py-1.5 pl-4 pr-2 shadow-lg">
        <div className="flex flex-auto items-center justify-between whitespace-nowrap max-sm:pr-4">
          <span className="text-sm font-medium text-fg tabular-nums">{t("toolbar.selected", { count })}</span>
          <Button variant="link" size="sm" onClick={allSelected ? onClear : onSelectAll} className="ml-3">
            {allSelected ? t("toolbar.clear") : t("toolbar.selectAll")}
          </Button>
        </div>

        {/* A line between the two only where they always share a row. */}
        <span className="mx-1.5 h-5 w-px bg-border max-sm:hidden" aria-hidden="true" />

        <div className="-ml-2 flex flex-auto items-center gap-3 sm:ml-0 sm:gap-1">
          <Tooltip content={t("toolbar.edit")} side="top">
            <IconButton
              label={t("toolbar.editSelected")}
              size="sm"
              // Imports still in flight have no record to edit yet.
              disabled={selected.length === 0}
              onClick={() => setEditOpen(true)}
              icon={<PencilSimple size={16} weight="regular" aria-hidden="true" />}
            />
          </Tooltip>
          <Tooltip content={t("toolbar.addToCollection")} side="top">
            <IconButton
              label={t("toolbar.addSelected")}
              size="sm"
              disabled={disabled}
              onClick={() => setCollectionOpen(true)}
              icon={<FolderPlus size={16} weight="regular" aria-hidden="true" />}
            />
          </Tooltip>
          {onExport && (
            <Tooltip content={t("toolbar.export")} side="top">
              <IconButton
                label={t("toolbar.exportSelected")}
                size="sm"
                // Only books whose files are on this device have one to export.
                disabled={exporting || !selected.some(canExportBook)}
                aria-busy={exporting}
                onClick={onExport}
                icon={exporting ? <Spinner size="sm" /> : <Export size={16} weight="regular" aria-hidden="true" />}
              />
            </Tooltip>
          )}
          <Tooltip content={t("toolbar.removeTooltip")} side="top">
            <IconButton
              label={t("toolbar.removeSelected")}
              size="sm"
              disabled={disabled}
              onClick={() => setRemoveOpen(true)}
              className="hover:text-danger"
              icon={<Trash size={16} weight="regular" aria-hidden="true" />}
            />
          </Tooltip>

          {pluginItems.length > 0 && (
            <DropdownMenu
              side="top"
              align="right"
              triggerLabel={t("plugins:viewer.more")}
              triggerTooltip={t("plugins:viewer.more")}
              // Imports still in flight are nothing a plugin could be told of.
              disabled={selected.length === 0}
              trigger={
                <span className={iconButtonClassName({ size: "sm" })}>
                  <DotsThree size={16} weight="bold" aria-hidden="true" />
                </span>
              }
              items={pluginItems}
            />
          )}

          <div className="ml-auto flex items-center gap-2.5 pl-1.5">
            <span className="h-5 w-px bg-border" aria-hidden="true" />
            <Button variant="ghost" size="sm" onClick={onDone} className="whitespace-nowrap">
              {t("actions.done")}
            </Button>
          </div>
        </div>
      </div>

      <BooksRemoveDialog
        count={count}
        open={removeOpen}
        onClose={() => setRemoveOpen(false)}
        onConfirm={() => {
          setRemoveOpen(false);
          onRemove();
        }}
      />

      <BooksEditDialog
        books={selected}
        open={editOpen}
        onClose={() => setEditOpen(false)}
        onSaved={() => {
          setEditOpen(false);
          onEdited();
        }}
      />

      <AddToCollectionDialog
        open={collectionOpen}
        count={count}
        collections={collections}
        onClose={() => setCollectionOpen(false)}
        onAssign={onAssignCollection}
        onCreate={onCreateCollection}
      />
    </div>,
    document.body,
  );
}
