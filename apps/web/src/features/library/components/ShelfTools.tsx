import { useMemo } from "react";
import { AddToCollectionDialog } from "@/features/shelf";
import { BooksRemoveDialog } from "@/features/shelf";
import { NewCollectionDialog } from "@/features/shelf";
import { ShelfDragDock } from "@/features/shelf";
import { ShelfSelectionToolbar } from "@/features/shelf";
import { useShelfBookDrag } from "@/features/shelf";
import type { useShelfSelection } from "@/features/shelf";
import type { useBookExport } from "../hooks/useBookExport";
import type { Collection } from "../lib/library-types";
import { useShelfSource } from "../state/shelf-source";

/** What a drop or a book's menu asks for, until its dialog resolves it. */
export type ShelfBookAction = { kind: "new-collection" | "remove" | "add-to-collection"; ids: string[] };

type ShelfToolsProps = {
  selection: ReturnType<typeof useShelfSelection>;
  /** The books the page shows, which "Select all" selects. */
  selectable: string[];
  bookExport: ReturnType<typeof useBookExport>;
  activeCollection: Collection | null;
  action: ShelfBookAction | null;
  onAction: (action: ShelfBookAction | null) => void;
  /** Put books into a collection, or out of any (null). */
  onAssign: (ids: string[], collectionId: string | null) => void;
  /** These books are leaving the page. */
  onLeave: (ids: string[]) => void;
};

/** What works on the books of a page from outside its cards: the selection bar, the dock a drag drops on, the dialogs. */
export function ShelfTools({
  selection: { active, ids, selectedIds, exit, clear, selectAll },
  selectable,
  bookExport,
  activeCollection,
  action,
  onAction,
  onAssign,
  onLeave,
}: ShelfToolsProps) {
  const { books, collections, onSetBooksCollection, onCreateCollection, onBulkRemove } = useShelfSource();
  const bookDragActive = useShelfBookDrag();
  // Batch edits reach durable books only; an import still in flight has no record to edit yet.
  const selectedBooks = useMemo(() => books.filter((book) => selectedIds.has(book.id)), [books, selectedIds]);
  const close = () => onAction(null);

  return (
    <>
      {/* While a drag is in flight the dock takes the toolbar's spot — both
          are fixed bottom-center, and mid-drag the drop zones are the only
          actionable surface anyway. */}
      {active && books.length > 0 && !bookDragActive && (
        <ShelfSelectionToolbar
          selected={selectedBooks}
          count={ids.length}
          total={selectable.length}
          collections={collections}
          onSelectAll={() => selectAll(selectable)}
          onClear={clear}
          onAssignCollection={(collectionId) => {
            onSetBooksCollection(ids, collectionId);
            exit();
          }}
          onCreateCollection={onCreateCollection}
          onRemove={() => {
            onBulkRemove(ids);
            exit();
          }}
          onEdited={exit}
          onExport={
            bookExport.available
              ? () => {
                  // exportBooks reports its own failures and never rejects.
                  void bookExport.exportBooks(selectedBooks).then((exported) => {
                    if (exported) exit();
                  });
                }
              : undefined
          }
          exporting={bookExport.exporting}
          onDone={exit}
        />
      )}

      {bookDragActive && (
        <ShelfDragDock
          collections={activeCollection ? collections.filter((c) => c.id !== activeCollection.id) : collections}
          inCollection={Boolean(activeCollection)}
          onAssign={onAssign}
          onNewCollection={(droppedIds) => onAction({ kind: "new-collection", ids: droppedIds })}
          onDelete={(droppedIds) => onAction({ kind: "remove", ids: droppedIds })}
        />
      )}

      <NewCollectionDialog
        open={action?.kind === "new-collection"}
        count={action?.kind === "new-collection" ? action.ids.length : 0}
        onClose={close}
        onCreate={async (name) => {
          if (action?.kind !== "new-collection") return false;
          const collection = await onCreateCollection(name);
          if (!collection) return false;
          onAssign(action.ids, collection.id);
          close();
          return true;
        }}
      />
      <AddToCollectionDialog
        open={action?.kind === "add-to-collection"}
        count={action?.kind === "add-to-collection" ? action.ids.length : 0}
        collections={collections}
        onClose={close}
        onAssign={(collectionId) => {
          if (action?.kind === "add-to-collection") onSetBooksCollection(action.ids, collectionId);
        }}
        onCreate={onCreateCollection}
      />
      <BooksRemoveDialog
        open={action?.kind === "remove"}
        count={action?.kind === "remove" ? action.ids.length : 0}
        onClose={close}
        onConfirm={() => {
          if (action?.kind === "remove") {
            onBulkRemove(action.ids);
            onLeave(action.ids);
          }
          close();
        }}
      />
    </>
  );
}
