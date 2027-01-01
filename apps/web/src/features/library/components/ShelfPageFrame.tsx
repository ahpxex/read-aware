import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSetAtom } from "jotai";
import { useEscapeLayer } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useBookWords } from "@/features/shelf";
import { useShelfSelection } from "@/features/shelf";
import { usePage } from "@/state/page";
import { shelfPagesAtom } from "@/features/shelf";
import { PluginPageContext } from "@/features/plugins";
import { useBookExport } from "../hooks/useBookExport";
import { usePluginPageScope } from "../hooks/usePluginPageScope";
import { useShelfContents } from "../hooks/useShelfContents";
import { useShelfLevel } from "../hooks/useShelfLevel";
import type { LibraryBook } from "../lib/library-types";
import { ShelfPageContext, type ShelfCards, type ShelfPage } from "../state/shelf-page";
import { useShelfSource } from "../state/shelf-source";
import { ShelfTools, type ShelfBookAction } from "./ShelfTools";

/**
 * A page that shows the shelf's books: what it is looking at, its selection,
 * and the tools for it (the selection bar, the places to drop a book, the
 * dialogs), once for all the parts on it. The library page is one; a plugin's
 * page that holds the shelf's parts is another, with all of this for itself.
 */
export function ShelfPageFrame({
  title,
  shape = "shelf",
  children,
}: {
  title?: string;
  /**
   * `column` for a page that shows none of the shelf's parts: only its blocks follow what it is looking at.
   * `bare` for one that is a drawing from edge to edge.
   */
  shape?: "shelf" | "column" | "bare";
  children: ReactNode;
}) {
  const page = usePage();
  const source = useShelfSource();
  const { books, onSetBooksCollection, onOpenCollection } = source;
  const contents = useShelfContents(source);
  const { view, alone, activeCollection, filtered, setActiveCollectionId, clearFilter, narrow } = contents;
  const selection = useShelfSelection(books);
  const { active, ids, selectedIds, enter, exit, toggle } = selection;
  const bookExport = useBookExport();
  const words = useBookWords(books);
  // A drop on "new collection" / "remove", or a book menu's "Add to
  // collection…", hands its book ids to a dialog; the pending action lives
  // here until the dialog resolves it.
  const [bookAction, setBookAction] = useState<ShelfBookAction | null>(null);

  const setShelfPages = useSetAtom(shelfPagesAtom);
  useEffect(() => {
    if (page === "shelf" || shape !== "shelf") return;
    setShelfPages((pages) => new Set(pages).add(page));
    return () => setShelfPages((pages) => new Set([...pages].filter((other) => other !== page)));
  }, [page, shape, setShelfPages]);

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
  const dropOnCollection = useCallback(
    (collectionId: string, droppedIds: string[]) => assignDraggedBooks(droppedIds, collectionId),
    [assignDraggedBooks],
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

  // Leave selection mode if the library empties out from under it.
  useEffect(() => {
    if (active && books.length === 0) exit();
  }, [active, books.length, exit]);

  const openCollection = (id: string | null) => {
    setActiveCollectionId(id);
    if (id) onOpenCollection(id);
  };

  // From the inside out: a group shown alone, then what the page is narrowed to.
  useEscapeLayer(filtered && !alone && !active, clearFilter);
  useEscapeLayer(alone !== undefined && !active, () => narrow(null));

  const rootRef = useRef<HTMLDivElement>(null);
  const moved = useShelfLevel(contents.level, rootRef);

  const [shown, setShown] = useState<ReadonlyMap<string, readonly LibraryBook[]>>(() => new Map());
  const showBooks = useCallback<ShelfPage["showBooks"]>(
    (part, list) =>
      setShown((parts) => {
        if (list ? parts.get(part) === list : !parts.has(part)) return parts;
        const next = new Map(parts);
        if (list) next.set(part, list);
        else next.delete(part);
        return next;
      }),
    [],
  );
  const selectable = useMemo(() => [...new Set([...shown.values()].flat().map(({ id }) => id))], [shown]);

  const cards: ShelfCards = {
    words,
    pendingBookIds: contents.pendingBookIds,
    openingBookId: source.openingBookId,
    getDragIds: dragIdsFor,
    onDropBooksOnCollection: dropOnCollection,
    // Collections are flat: inside one, every book already shares it,
    // so gathering books into a new collection is a top-level gesture.
    onDropBooksOnBook: activeCollection ? undefined : mergeDraggedBooks,
    onAddToCollection: addBookToCollection,
    onStartSelection: startSelectionWith,
    onOpenCollection: openCollection,
    selecting: active,
    selectedIds,
    onSelect: source.onOpenBook,
    onRemove: source.onRemoveBook,
    onToggleStar: source.onToggleStar,
    onExport: bookExport.available ? bookExport.exportBook : undefined,
    onUpdateMetadata: source.onUpdateBookMetadata,
    onToggleSelect: toggleBook,
  };

  const pluginPage = usePluginPageScope(contents, selection);

  return (
    <ShelfPageContext.Provider
      value={{
        title,
        contents,
        cards,
        selecting: active,
        exitSelection: exit,
        openCollection,
        moved,
        showBooks,
      }}
    >
      <div
        ref={rootRef}
        className={cn(
          "ra-motion-page-enter mx-auto flex min-h-full w-full flex-col",
          shape !== "bare" && "px-6",
          shape === "column" && "max-w-5xl pt-8",
          shape === "shelf" && "pt-5 sm:pt-6",
          // The cover grid flows to fill any window; list rows keep a readable
          // measure instead of stretching across an ultra-wide monitor.
          shape === "shelf" && view.layout === "list" && "max-w-screen-2xl",
          // Extra bottom room so the floating selection bar never covers the last row.
          shape === "bare"
            ? undefined
            : active
              ? "pb-[calc(7rem+var(--ra-safe-bottom))]"
              : "pb-[max(2rem,calc(1rem+var(--ra-safe-bottom)))] sm:pb-[max(2.5rem,calc(1rem+var(--ra-safe-bottom)))]",
        )}
      >
        <PluginPageContext.Provider value={pluginPage}>{children}</PluginPageContext.Provider>
        <ShelfTools
          selection={selection}
          selectable={selectable}
          bookExport={bookExport}
          activeCollection={activeCollection}
          action={bookAction}
          onAction={setBookAction}
          onAssign={assignDraggedBooks}
          onLeave={exitSelectionFor}
        />
      </div>
    </ShelfPageContext.Provider>
  );
}
