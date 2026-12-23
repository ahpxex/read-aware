import { useMemo, useRef, useState, type CSSProperties, type SyntheticEvent } from "react";
import { Eyebrow, Skeleton } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import type { BookMetadataPatch, LibraryBook, ShelfEntry, ShelfSection } from "@/features/library/lib/library-types";
import { collectionTileData } from "../lib/collection-tile-data";
import type { ShelfLayout } from "../lib/shelf-view";
import { placeSections, WHOLE_SHELF_LIMIT, windowSections } from "../lib/shelf-window";
import { useShelfWindow } from "../hooks/useShelfWindow";
import { BookCover } from "./BookCover";
import { BookRow } from "./BookRow";
import { CollectionTile } from "./CollectionTile";

/**
 * The cover grid. Above 2xl the fixed column steps hand over to auto-fill, so
 * covers keep flowing into new columns on any wider window instead of gaining
 * gutters.
 */
export const SHELF_GRID =
  "grid grid-cols-3 gap-x-4 gap-y-8 sm:grid-cols-4 sm:gap-x-5 md:grid-cols-5 md:gap-x-6 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]";

const entryKey = (entry: ShelfEntry) =>
  entry.kind === "collection" ? `collection-${entry.collection.id}` : entry.book.id;

type SectionBodyProps = {
  /** Books and collections, in shelf order: all of the section's, or the part of them in view. */
  entries: ShelfEntry[];
  /** An entry to keep out of view, in its place: the reader has its menu or dialog open, or drags it. */
  held?: { entry: ShelfEntry; top: number } | null;
  style?: CSSProperties;
  layout: ShelfLayout;
  pendingBookIds?: ReadonlySet<string>;
  onOpenCollection?: (id: string) => void;
  selecting?: boolean;
  selectedIds?: Set<string>;
  onSelect?: (book: LibraryBook) => void;
  onRemove?: (book: LibraryBook) => void;
  onToggleStar?: (book: LibraryBook) => void;
  /** Export the book's original file; absent where the platform cannot. */
  onExport?: (book: LibraryBook) => void;
  onUpdateMetadata?: (book: LibraryBook, patch: BookMetadataPatch) => void;
  onToggleSelect?: (book: LibraryBook) => void;
  /** Ids a card drags for this book (selection-aware); absence disables dragging. */
  getDragIds?: (book: LibraryBook) => string[];
  /** Books dragged from the shelf were dropped on a collection tile. */
  onDropBooksOnCollection?: (collectionId: string, ids: string[]) => void;
  /**
   * Books dragged from the shelf were dropped on another book: receives the
   * new collection's members, the target first. Absence makes books no drop targets.
   */
  onDropBooksOnBook?: (memberIds: string[]) => void;
  /** A book's action menu asked to put it in a collection. */
  onAddToCollection?: (book: LibraryBook) => void;
  /** A book's action menu asked to start selecting, with that book chosen. */
  onStartSelection?: (book: LibraryBook) => void;
  /** Book currently being opened (spinner feedback on its cover). */
  openingBookId?: string | null;
};

function PendingBookPlaceholder({ layout }: { layout: ShelfLayout }) {
  if (layout === "list") {
    return (
      <div aria-hidden="true" className="flex items-center gap-4 rounded-control px-2 py-2">
        <Skeleton variant="rectangular" className="h-16 w-11 shrink-0 rounded-mark" />
        <div className="min-w-0 flex-1 space-y-2">
          <Skeleton variant="text" className="w-1/3" />
          <Skeleton variant="text" className="w-1/5" />
        </div>
      </div>
    );
  }

  return (
    <div aria-hidden="true" className="w-full max-w-32 justify-self-start space-y-2.5 sm:max-w-36 lg:max-w-44">
      <Skeleton variant="rectangular" className="aspect-[2/3] w-full rounded-mark" />
      <Skeleton variant="text" className="w-3/4" />
    </div>
  );
}

function SectionBody({
  entries,
  held,
  style,
  layout,
  pendingBookIds,
  onOpenCollection,
  selecting,
  selectedIds,
  onSelect,
  onRemove,
  onToggleStar,
  onExport,
  onUpdateMetadata,
  onToggleSelect,
  getDragIds,
  onDropBooksOnCollection,
  onDropBooksOnBook,
  onAddToCollection,
  onStartSelection,
  openingBookId,
}: SectionBodyProps) {
  const card = (entry: ShelfEntry) => {
    if (entry.kind === "collection") {
      const { id } = entry.collection;
      return (
        <CollectionTile
          data={collectionTileData(entry.collection, entry.members)}
          layout={layout}
          onOpen={() => onOpenCollection?.(id)}
          onDropBooks={onDropBooksOnCollection ? (ids) => onDropBooksOnCollection(id, ids) : undefined}
        />
      );
    }
    const { book } = entry;
    if (pendingBookIds?.has(book.id)) return <PendingBookPlaceholder layout={layout} />;
    const Card = layout === "list" ? BookRow : BookCover;
    return (
      <Card
        book={book}
        getDragIds={getDragIds}
        onDropBooks={onDropBooksOnBook}
        onAddToCollection={onAddToCollection}
        onStartSelection={onStartSelection}
        selecting={selecting}
        selected={selectedIds?.has(book.id) ?? false}
        opening={book.id === openingBookId}
        onClick={onSelect}
        onRemove={onRemove}
        onToggleStar={onToggleStar}
        onExport={onExport}
        onUpdateMetadata={onUpdateMetadata}
        onToggleSelect={onToggleSelect}
      />
    );
  };

  // Every entry is a keyed child of one parent, whatever row it is in: a card
  // whose book moves (its title changed in its own dialog) stays the same card.
  const items = entries.map((entry) => (
    <div
      key={entryKey(entry)}
      data-shelf-entry={entryKey(entry)}
      className={layout === "list" ? undefined : "contents"}
    >
      {card(entry)}
    </div>
  ));
  if (held)
    items.push(
      <div
        key={entryKey(held.entry)}
        data-shelf-entry={entryKey(held.entry)}
        className="absolute inset-x-0"
        style={{ top: held.top }}
      >
        {card(held.entry)}
      </div>,
    );

  return (
    <div
      data-shelf-body=""
      className={layout === "list" ? "flex flex-col divide-y divide-border/60" : SHELF_GRID}
      style={style}
    >
      {items}
    </div>
  );
}

type ShelfProps = {
  sections: ShelfSection[];
  layout: ShelfLayout;
  /** Prepared imports rendered in their real sorted positions. */
  pendingBookIds?: ReadonlySet<string>;
  onOpenCollection?: (id: string) => void;
  selecting?: boolean;
  selectedIds?: Set<string>;
  onSelect?: (book: LibraryBook) => void;
  onRemove?: (book: LibraryBook) => void;
  onToggleStar?: (book: LibraryBook) => void;
  /** Export the book's original file; absent where the platform cannot. */
  onExport?: (book: LibraryBook) => void;
  onUpdateMetadata?: (book: LibraryBook, patch: BookMetadataPatch) => void;
  onToggleSelect?: (book: LibraryBook) => void;
  /** Ids a card drags for this book (selection-aware); absence disables dragging. */
  getDragIds?: (book: LibraryBook) => string[];
  /** Books dragged from the shelf were dropped on a collection tile. */
  onDropBooksOnCollection?: (collectionId: string, ids: string[]) => void;
  /**
   * Books dragged from the shelf were dropped on another book: receives the
   * new collection's members, the target first. Absence makes books no drop targets.
   */
  onDropBooksOnBook?: (memberIds: string[]) => void;
  /** A book's action menu asked to put it in a collection. */
  onAddToCollection?: (book: LibraryBook) => void;
  /** A book's action menu asked to start selecting, with that book chosen. */
  onStartSelection?: (book: LibraryBook) => void;
  /** Book currently being opened (spinner feedback on its cover). */
  openingBookId?: string | null;
  className?: string;
};

/**
 * The shelf's sections. A shelf of thousands of books renders only the cards
 * around the view, at the place they would have on the whole shelf. The shared
 * `VirtualRows` does not serve here: it mounts each row in a container of its
 * own, so a book that moves to another row would lose the dialog the reader
 * has open on it.
 */
export function Shelf({ sections, layout, className, ...cards }: ShelfProps) {
  const root = useRef<HTMLDivElement>(null);
  const count = useMemo(() => sections.reduce((total, section) => total + section.entries.length, 0), [sections]);
  const view = useShelfWindow(root, layout, count > WHOLE_SHELF_LIMIT);
  // The entry the reader is acting on: it has the focus (its menu and dialogs
  // count, React passes their events up through it) or is being dragged.
  const [heldKey, setHeldKey] = useState<string | null>(null);
  const hold = (event: SyntheticEvent) => {
    const path = (event.nativeEvent.composedPath?.() ?? []) as Element[];
    const entry = path.find((node) => node.getAttribute?.("data-shelf-entry"));
    // A dialog lies outside its card in the document: its card is already held.
    if (entry) setHeldKey(entry.getAttribute("data-shelf-entry"));
  };

  const metrics = view?.metrics;
  const places = useMemo(() => (metrics ? placeSections(sections, metrics) : null), [sections, metrics]);

  if (!view || !places)
    return (
      <div ref={root} className={cn(layout === "list" ? "space-y-8" : "space-y-12", className)}>
        {sections.map((section, index) => (
          <section key={section.label || `section-${index}`}>
            {section.label && (
              <Eyebrow data-shelf-label="" className="mb-4 block">
                {section.label}
              </Eyebrow>
            )}
            <SectionBody entries={section.entries} layout={layout} {...cards} />
          </section>
        ))}
      </div>
    );

  const windows = windowSections(sections, places, view.metrics, view);
  const held = heldKey === null ? null : findEntry(sections, heldKey);
  if (held && !windows.some((shown) => shown.section === held.section))
    windows.push({ section: held.section, top: places.sections[held.section]!.top, start: 0, end: 0, offset: 0 });

  return (
    <div
      ref={root}
      className={cn("relative", className)}
      style={{ height: places.height }}
      onFocusCapture={hold}
      onDragStartCapture={hold}
    >
      {windows.map(({ section: index, top, start, end, offset }) => {
        const section = sections[index]!;
        const outside = held?.section === index && (held.index < start || held.index >= end);
        const row = outside ? Math.floor(held.index / view.metrics.columns) : 0;
        return (
          <section key={section.label || `section-${index}`} className="absolute inset-x-0" style={{ top }}>
            {section.label && (
              <Eyebrow data-shelf-label="" className="mb-4 block">
                {section.label}
              </Eyebrow>
            )}
            <SectionBody
              entries={section.entries.slice(start, end)}
              held={outside ? { entry: held.entry, top: row * view.metrics.pitch - offset } : null}
              style={{ position: "relative", top: offset }}
              layout={layout}
              {...cards}
            />
          </section>
        );
      })}
    </div>
  );
}

function findEntry(sections: ShelfSection[], key: string) {
  for (const [section, { entries }] of sections.entries()) {
    const index = entries.findIndex((entry) => entryKey(entry) === key);
    if (index >= 0) return { section, index, entry: entries[index]! };
  }
  return null;
}
