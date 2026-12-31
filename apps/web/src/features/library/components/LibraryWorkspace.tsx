import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtom, useAtomValue } from "jotai";
import { Books } from "@phosphor-icons/react";
import { Body, Button, EmptyState, InlineError, Skeleton, useEscapeLayer } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { describeError, useTranslation } from "@/i18n";
import { Shelf, SHELF_GRID } from "@/features/shelf/components/Shelf";
import { AddToCollectionDialog } from "@/features/shelf";
import { BooksRemoveDialog } from "@/features/shelf/components/BookDialogs";
import { CollectionHeader } from "@/features/shelf/components/CollectionHeader";
import { NewCollectionDialog } from "@/features/shelf/components/NewCollectionDialog";
import { ShelfDragDock } from "@/features/shelf/components/ShelfDragDock";
import { ShelfSelectionToolbar } from "@/features/shelf/components/ShelfSelectionToolbar";
import { deriveShelfView, type ShelfCollection } from "@/features/shelf/lib/derive-shelf-view";
import { useBookWords } from "@/features/shelf/hooks/useBookWords";
import { useShelfBookDrag } from "@/features/shelf/hooks/useShelfBookDrag";
import { useShelfFacet } from "@/features/shelf/hooks/useShelfFacet";
import { useShelfSelection } from "@/features/shelf/hooks/useShelfSelection";
import { useBookExport } from "../hooks/useBookExport";
import { useShelfLevel } from "../hooks/useShelfLevel";
import { usePageTitleInHeader } from "@/features/navigation";
import { PluginSections } from "@/features/plugins";
import { ShelfPageTitle } from "./ShelfPageTitle";
import { activeCollectionAtom, shelfViewAtom } from "@/state/ui";
import type { BookMetadataPatch, Collection, LibraryBook } from "../lib/library-types";

type LibraryWorkspaceProps = {
  isReady: boolean;
  /** The store could not be read and nothing has been read since: shown in the shelf's place. */
  loadFailure?: { error: unknown } | null;
  /** Read the store again after a failed load. */
  onRetryLoad?: () => void;
  books: LibraryBook[];
  /** Prepared imports whose files are not durable yet. */
  pendingBooks?: LibraryBook[];
  collections: Collection[];
  /** Book currently being opened (spinner feedback on its cover). */
  openingBookId?: string | null;
  /** Files currently in the import pipeline; also keeps an empty shelf out of its empty state. */
  importingCount?: number;
  onImport: () => void;
  onOpenBook: (book: LibraryBook) => void;
  onRemoveBook: (book: LibraryBook) => void;
  onToggleStar: (book: LibraryBook) => void;
  onUpdateBookMetadata: (book: LibraryBook, patch: BookMetadataPatch) => void;
  onBulkRemove: (ids: string[]) => void;
  onCreateCollection: (name: string) => Promise<Collection | null>;
  onRenameCollection: (id: string, name: string) => void;
  /** The reader opened a collection on the shelf (recorded; the view itself opens here). */
  onOpenCollection: (id: string) => void;
  onDeleteCollection: (id: string) => void;
  onSetBooksCollection: (ids: string[], collectionId: string | null) => void;
};

/**
 * Memoized: the app keeps the shelf mounted (hidden) while another page shows,
 * and re-renders it on every page switch with the same props. Every prop is a
 * stable reference (the library's callbacks are memoized), so a switch back
 * reveals the shelf without rebuilding its covers.
 */
export const LibraryWorkspace = memo(function LibraryWorkspace({
  isReady,
  loadFailure = null,
  onRetryLoad,
  books,
  pendingBooks = [],
  collections,
  openingBookId,
  importingCount = 0,
  onImport,
  onOpenBook,
  onRemoveBook,
  onToggleStar,
  onUpdateBookMetadata,
  onBulkRemove,
  onCreateCollection,
  onRenameCollection,
  onOpenCollection,
  onDeleteCollection,
  onSetBooksCollection,
}: LibraryWorkspaceProps) {
  const { t } = useTranslation(["shelf", "common"]);
  const shelfView = useAtomValue(shelfViewAtom);
  const [activeCollectionId, setActiveCollectionId] = useAtom(activeCollectionAtom);
  const { active, ids, selectedIds, enter, exit, clear, toggle, selectAll } = useShelfSelection(books);
  const [showPendingBooks, setShowPendingBooks] = useState(false);
  const bookDragActive = useShelfBookDrag();
  // A drop on "new collection" / "remove", or a book menu's "Add to
  // collection…", hands its book ids to a dialog; the pending action lives
  // here until the dialog resolves it.
  const [bookAction, setBookAction] = useState<{
    kind: "new-collection" | "remove" | "add-to-collection";
    ids: string[];
  } | null>(null);

  const toggleBook = useCallback((book: LibraryBook) => toggle(book.id), [toggle]);

  // A selected card drags the whole selection; anything else drags itself.
  const dragIdsFor = useCallback(
    (book: LibraryBook) => (active && selectedIds.has(book.id) && ids.length > 0 ? ids : [book.id]),
    [active, selectedIds, ids],
  );

  // Selection mode ends when the dragged books were the selection — its books
  // just left the visible shelf slice, so a lingering toolbar would act on ids
  // the user can no longer see.
  const exitSelectionFor = useCallback(
    (draggedIds: string[]) => {
      if (active && draggedIds.some((id) => selectedIds.has(id))) exit();
    },
    [active, selectedIds, exit],
  );

  const assignDraggedBooks = useCallback(
    (draggedIds: string[], collectionId: string | null) => {
      onSetBooksCollection(draggedIds, collectionId);
      exitSelectionFor(draggedIds);
    },
    [onSetBooksCollection, exitSelectionFor],
  );

  // A drag dropped on another book gathers both into a new collection, named
  // through the same dialog as the dock's "new collection" zone.
  const mergeDraggedBooks = useCallback(
    (memberIds: string[]) => setBookAction({ kind: "new-collection", ids: memberIds }),
    [],
  );

  // A book's action menu: collect that one book, or start selecting with it.
  const addBookToCollection = useCallback(
    (book: LibraryBook) => setBookAction({ kind: "add-to-collection", ids: [book.id] }),
    [],
  );
  const startSelectionWith = useCallback((book: LibraryBook) => enter([book.id]), [enter]);

  // Native imports normally finish before feedback is useful. Slow imports use
  // their fully prepared book record as a sorted placeholder, so the reserved
  // slot and the committed book's final slot are identical.
  useEffect(() => {
    if (pendingBooks.length === 0) {
      setShowPendingBooks(false);
      return;
    }
    if (books.length === 0) {
      setShowPendingBooks(true);
      return;
    }
    const timer = window.setTimeout(() => setShowPendingBooks(true), 450);
    return () => window.clearTimeout(timer);
  }, [books.length, pendingBooks.length]);

  const visiblePendingBooks = useMemo(
    () => (books.length === 0 || showPendingBooks ? pendingBooks : []),
    [books.length, pendingBooks, showPendingBooks],
  );
  const pendingBookIds = useMemo(() => new Set(visiblePendingBooks.map((book) => book.id)), [visiblePendingBooks]);
  const shelfBooks = useMemo(() => [...books, ...visiblePendingBooks], [books, visiblePendingBooks]);

  const activeCollection = activeCollectionId ? (collections.find((c) => c.id === activeCollectionId) ?? null) : null;

  // Pop back to the top level if the open collection was deleted.
  useEffect(() => {
    if (activeCollectionId && !collections.some((c) => c.id === activeCollectionId)) {
      setActiveCollectionId(null);
    }
  }, [activeCollectionId, collections, setActiveCollectionId]);

  // Leave selection mode if the library empties out from under it.
  useEffect(() => {
    if (active && books.length === 0) exit();
  }, [active, books.length, exit]);

  const visible = useMemo(
    () =>
      activeCollection
        ? shelfBooks.filter((b) => b.collectionId === activeCollection.id)
        : shelfBooks.filter((b) => !b.collectionId),
    [activeCollection, shelfBooks],
  );

  // Batch edits reach durable books only; an import still in flight has no record to edit yet.
  const selectedBooks = useMemo(() => books.filter((book) => selectedIds.has(book.id)), [books, selectedIds]);
  const bookExport = useBookExport();

  // Collections stand among the books at the top level only, with their true members.
  const shelfCollections: ShelfCollection[] = useMemo(() => {
    if (activeCollectionId) return [];
    const members = new Map<string, LibraryBook[]>();
    for (const book of books) {
      if (!book.collectionId) continue;
      const list = members.get(book.collectionId) ?? [];
      list.push(book);
      members.set(book.collectionId, list);
    }
    return collections.map((collection) => ({ collection, members: members.get(collection.id) ?? [] }));
  }, [activeCollectionId, books, collections]);

  const facet = useShelfFacet(shelfView.group, books);
  const words = useBookWords(books);
  const allSections = useMemo(
    () => deriveShelfView(visible, shelfCollections, shelfView, t, facet),
    [visible, shelfCollections, shelfView, t, facet],
  );
  // One of the grouping's groups shown alone. It belongs to where it was
  // chosen: another grouping, another collection, or a group that no longer
  // holds a book shows them all.
  const [narrowing, setNarrowing] = useState<{ level: string; section: string } | null>(null);
  const groupingLevel = `${activeCollectionId ?? ""} ${shelfView.group}`;
  const alone =
    narrowing?.level === groupingLevel ? allSections.find((section) => section.id === narrowing.section) : undefined;
  const sections = useMemo(() => (alone ? [alone] : allSections), [alone, allSections]);
  const narrow = (section: string | null) => {
    // What is selected here is out of sight there.
    if (active) exit();
    setNarrowing(section === null ? null : { level: groupingLevel, section });
  };
  useEscapeLayer(alone !== undefined && !active, () => setNarrowing(null));
  const selectable = useMemo(
    () => (alone ? alone.entries.flatMap((entry) => (entry.kind === "book" ? [entry.book] : [])) : visible),
    [alone, visible],
  );

  const openCollection = (id: string | null) => {
    setActiveCollectionId(id);
    if (id) onOpenCollection(id);
  };

  const titleInHeader = usePageTitleInHeader();
  const collectionCount = activeCollection ? books.filter((b) => b.collectionId === activeCollection.id).length : 0;

  const rootRef = useRef<HTMLDivElement>(null);
  const level = [
    ...(activeCollectionId ? [`collection ${activeCollectionId}`] : []),
    ...(alone ? [`group ${alone.id}`] : []),
  ];
  const levelMoved = useShelfLevel(level, rootRef);

  return (
    <div
      ref={rootRef}
      className={cn(
        "ra-motion-page-enter mx-auto flex min-h-full w-full flex-col px-6 pt-5 sm:pt-6",
        // The cover grid flows to fill any window; list rows keep a readable
        // measure instead of stretching across an ultra-wide monitor.
        shelfView.layout === "list" && "max-w-screen-2xl",
        // Extra bottom room so the floating selection bar never covers the last row.
        active
          ? "pb-[calc(7rem+var(--ra-safe-bottom))]"
          : "pb-[max(2rem,calc(1rem+var(--ra-safe-bottom)))] sm:pb-[max(2.5rem,calc(1rem+var(--ra-safe-bottom)))]",
      )}
    >
      <ShelfPageTitle
        books={books}
        collections={collections}
        activeCollection={activeCollection}
        onOpen={(id) => {
          // What is selected here is out of sight there.
          if (active) exit();
          openCollection(id);
        }}
      />
      {/* While a drag is in flight the dock takes the toolbar's spot — both
          are fixed bottom-center, and mid-drag the drop zones are the only
          actionable surface anyway. */}
      {active && books.length > 0 && !bookDragActive && (
        <ShelfSelectionToolbar
          selected={selectedBooks}
          count={ids.length}
          total={selectable.length}
          collections={collections}
          onSelectAll={() => selectAll(selectable.map((book) => book.id))}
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

      {loadFailure ? (
        // Not an empty library: what it holds is unknown until a read succeeds.
        <LoadFailure error={loadFailure.error} onRetry={onRetryLoad} />
      ) : !isReady ? (
        // Skeleton shelf mirroring the real grid (see Shelf.tsx), so the load
        // reads as the shelf taking shape rather than a bare loading notice.
        <div className={SHELF_GRID}>
          {Array.from({ length: 12 }).map((_, index) => (
            <div key={index} className="space-y-2.5">
              <Skeleton variant="rectangular" className="aspect-[2/3] w-full rounded-mark" />
              <Skeleton variant="text" className="w-3/4" />
            </div>
          ))}
        </div>
      ) : books.length === 0 && importingCount === 0 ? (
        <div className="ra-motion-fade-in flex flex-1 items-center justify-center py-16">
          <EmptyState
            icon={<Books className="size-12 text-fg-subtle" weight="thin" />}
            title={t("workspace.emptyTitle")}
            // One call to action. Folder import is occasional and lives in the
            // header's More menu, the command palette and folder drag-and-drop.
            action={
              <Button size="sm" onClick={onImport}>
                {t("actions.import")}
              </Button>
            }
          />
        </div>
      ) : (
        // Fades in over the skeleton it replaces (same grid geometry), so the
        // ready swap reads as the shelf resolving rather than a hard cut.
        // Opening or leaving a collection or a group remounts it as a new page.
        <div key={level.join("\n") || "shelf"} className={levelMoved ? "ra-motion-page-enter" : "ra-motion-fade-in"}>
          {activeCollection && (
            <CollectionHeader
              key={activeCollection.id}
              collection={activeCollection}
              count={collectionCount}
              nameInHeader={titleInHeader}
              onRename={(name) => onRenameCollection(activeCollection.id, name)}
              onDelete={() => {
                onDeleteCollection(activeCollection.id);
                setActiveCollectionId(null);
              }}
            />
          )}

          {!activeCollection && !alone && <PluginSections place="shelf" className="pb-8" />}

          {sections.length === 0 ? (
            <Body size="sm" className="py-16 text-center text-fg-muted">
              {activeCollection ? t("workspace.emptyCollection") : t("workspace.nothingToShow")}
            </Body>
          ) : (
            <Shelf
              sections={sections}
              layout={shelfView.layout}
              words={words}
              onNarrow={narrow}
              narrowed={alone !== undefined}
              pendingBookIds={pendingBookIds}
              openingBookId={openingBookId}
              getDragIds={dragIdsFor}
              onDropBooksOnCollection={(collectionId, droppedIds) => assignDraggedBooks(droppedIds, collectionId)}
              // Collections are flat: inside one, every book already shares it,
              // so gathering books into a new collection is a top-level gesture.
              onDropBooksOnBook={activeCollection ? undefined : mergeDraggedBooks}
              onAddToCollection={addBookToCollection}
              onStartSelection={startSelectionWith}
              onOpenCollection={openCollection}
              selecting={active}
              selectedIds={selectedIds}
              onSelect={onOpenBook}
              onRemove={onRemoveBook}
              onToggleStar={onToggleStar}
              onExport={bookExport.available ? bookExport.exportBook : undefined}
              onUpdateMetadata={onUpdateBookMetadata}
              onToggleSelect={toggleBook}
            />
          )}
        </div>
      )}

      {bookDragActive && (
        <ShelfDragDock
          collections={activeCollection ? collections.filter((c) => c.id !== activeCollection.id) : collections}
          inCollection={Boolean(activeCollection)}
          onAssign={assignDraggedBooks}
          onNewCollection={(droppedIds) => setBookAction({ kind: "new-collection", ids: droppedIds })}
          onDelete={(droppedIds) => setBookAction({ kind: "remove", ids: droppedIds })}
        />
      )}

      <NewCollectionDialog
        open={bookAction?.kind === "new-collection"}
        count={bookAction?.kind === "new-collection" ? bookAction.ids.length : 0}
        onClose={() => setBookAction(null)}
        onCreate={async (name) => {
          if (bookAction?.kind !== "new-collection") return false;
          const collection = await onCreateCollection(name);
          if (!collection) return false;
          assignDraggedBooks(bookAction.ids, collection.id);
          setBookAction(null);
          return true;
        }}
      />
      <AddToCollectionDialog
        open={bookAction?.kind === "add-to-collection"}
        count={bookAction?.kind === "add-to-collection" ? bookAction.ids.length : 0}
        collections={collections}
        onClose={() => setBookAction(null)}
        onAssign={(collectionId) => {
          if (bookAction?.kind === "add-to-collection") onSetBooksCollection(bookAction.ids, collectionId);
        }}
        onCreate={onCreateCollection}
      />
      <BooksRemoveDialog
        open={bookAction?.kind === "remove"}
        count={bookAction?.kind === "remove" ? bookAction.ids.length : 0}
        onClose={() => setBookAction(null)}
        onConfirm={() => {
          if (bookAction?.kind === "remove") {
            onBulkRemove(bookAction.ids);
            exitSelectionFor(bookAction.ids);
          }
          setBookAction(null);
        }}
      />
    </div>
  );
});

/** The shelf's place while the store cannot be read: why, and a retry when one can help. */
function LoadFailure({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation(["shelf", "common"]);
  const failure = describeError(error);
  return (
    <div className="ra-motion-fade-in flex flex-1 items-center justify-center py-16">
      <InlineError
        className="w-full max-w-md"
        title={t("workspace.loadFailed")}
        onRetry={failure.retryable ? onRetry : undefined}
        retryLabel={t("common:errorBoundary.retry")}
      >
        {failure.body}
      </InlineError>
    </div>
  );
}
