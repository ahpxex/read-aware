import { useMemo, useRef, useState, type CSSProperties, type SyntheticEvent } from "react";
import { CaretLeft } from "@phosphor-icons/react";
import { Eyebrow, Skeleton } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { formatNumber, useTranslation } from "@/i18n";
import type { BookMetadataPatch, LibraryBook, ShelfEntry, ShelfSection } from "@/features/library/lib/library-types";
import { collectionTileData } from "../lib/collection-tile-data";
import type { ShelfLayout } from "../lib/shelf-view";
import { placeSections, WHOLE_SHELF_LIMIT, windowSections } from "../lib/shelf-window";
import { useShelfWindow, type CoverSize, type ShelfFit } from "../hooks/useShelfWindow";
import { BookCover } from "./BookCover";
import { BookRow } from "./BookRow";
import { CollectionTile } from "./CollectionTile";

const GRID = "grid gap-x-4 gap-y-8 sm:gap-x-5 md:gap-x-6";

/**
 * The cover grid. Above 2xl the fixed column steps hand over to auto-fill, so
 * covers keep flowing into new columns on any wider window instead of gaining
 * gutters. With something beside it the width left decides.
 */
export const SHELF_GRID = `${GRID} grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] group-has-[>[data-beside]]/wall:grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]!`;

/** The covers of a part, whose width says nothing about the window's. */
const PART_GRID: Record<CoverSize, string> = {
  small:
    "grid gap-x-3 gap-y-5 sm:gap-x-4 grid-cols-[repeat(auto-fill,minmax(4rem,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(5rem,1fr))]",
  standard: `${GRID} grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]`,
  large: `${GRID} grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(12rem,1fr))]`,
};

/** A cover grows with its column, up to this. */
const CARD_WIDTH: Record<CoverSize, string | undefined> = {
  small: "max-w-20 sm:max-w-24 lg:max-w-24",
  standard: undefined,
  large: "max-w-44 sm:max-w-56 lg:max-w-60",
};

export type { CoverSize };

const entryKey = (entry: ShelfEntry) =>
  entry.kind === "collection" ? `collection-${entry.collection.id}` : entry.book.id;

type SectionBodyProps = {
  /** What plugins say under the books, by book id; null keeps no line for it. */
  words?: ReadonlyMap<string, string> | null;
  /** Books and collections, in shelf order: all of the section's, or the part of them in view. */
  entries: ShelfEntry[];
  /** An entry to keep out of view, in its place: the reader has its menu or dialog open, or drags it. */
  held?: { entry: ShelfEntry; top: number } | null;
  style?: CSSProperties;
  layout: ShelfLayout;
  fit?: ShelfFit;
  size?: CoverSize;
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

function PendingBookPlaceholder({ layout, worded }: { layout: ShelfLayout; worded: boolean }) {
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
      {worded && <span className="block h-4" />}
    </div>
  );
}

function SectionBody({
  words = null,
  entries,
  held,
  style,
  layout,
  fit = "page",
  size = "standard",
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
          worded={words !== null}
          onOpen={() => onOpenCollection?.(id)}
          onDropBooks={onDropBooksOnCollection ? (ids) => onDropBooksOnCollection(id, ids) : undefined}
        />
      );
    }
    const { book } = entry;
    if (pendingBookIds?.has(book.id)) return <PendingBookPlaceholder layout={layout} worded={words !== null} />;
    const Card = layout === "list" ? BookRow : BookCover;
    return (
      <Card
        book={book}
        className={layout === "grid" ? CARD_WIDTH[size] : undefined}
        words={words ? (words.get(book.id) ?? "") : undefined}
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
      className={layout === "list" ? "flex flex-col" : fit === "part" ? PART_GRID[size] : SHELF_GRID}
      style={style}
    >
      {items}
    </div>
  );
}

type ShelfProps = {
  sections: ShelfSection[];
  layout: ShelfLayout;
  /** `part` for a shelf that is one of several things on its page; the page's own by default. */
  fit?: ShelfFit;
  /** Of the covers of a `part`. */
  size?: CoverSize;
  /** What plugins say under the books, by book id; null keeps no line for it. */
  words?: ReadonlyMap<string, string> | null;
  /** Show one section alone, or all of them again (null). Absent, headings are only read. */
  onNarrow?: (section: string | null) => void;
  /** The shelf shows one section of several alone. */
  narrowed?: boolean;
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
export function Shelf({
  sections,
  layout,
  fit = "page",
  size = "standard",
  className,
  onNarrow,
  narrowed = false,
  ...cards
}: ShelfProps) {
  const root = useRef<HTMLDivElement>(null);
  const count = useMemo(() => sections.reduce((total, section) => total + section.entries.length, 0), [sections]);
  const view = useShelfWindow(root, layout, fit === "part" || count > WHOLE_SHELF_LIMIT, fit, size);
  // The entry the reader is acting on: it has the focus (its menu and dialogs
  // count, React passes their events up through it) or is being dragged.
  const [heldAt, setHeldAt] = useState<{ section: string; entry: string } | null>(null);
  const hold = (event: SyntheticEvent) => {
    const path = (event.nativeEvent.composedPath?.() ?? []) as Element[];
    const entry = path.find((node) => node.getAttribute?.("data-shelf-entry"));
    // A dialog lies outside its card in the document: its card is already held.
    if (entry)
      setHeldAt({
        section: entry.closest("[data-shelf-section]")?.getAttribute("data-shelf-section") ?? "",
        entry: entry.getAttribute("data-shelf-entry")!,
      });
  };

  const metrics = view?.metrics;
  const places = useMemo(() => (metrics ? placeSections(sections, metrics) : null), [sections, metrics]);

  const heading = (section: ShelfSection) =>
    section.label && (
      <SectionHeading
        section={section}
        narrowed={narrowed}
        // One section alone has nothing to be told from.
        onNarrow={narrowed || sections.length > 1 ? onNarrow : undefined}
      />
    );

  if (!view || !places)
    return (
      <div ref={root} className={cn(layout === "list" ? "space-y-8" : "space-y-12", className)}>
        {sections.map((section) => (
          <section key={section.id} data-shelf-section={section.id}>
            {heading(section)}
            <SectionBody entries={section.entries} layout={layout} fit={fit} size={size} {...cards} />
          </section>
        ))}
      </div>
    );

  const windows = windowSections(sections, places, view.metrics, view);
  const held = heldAt === null ? null : findEntry(sections, heldAt);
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
          <section key={section.id} data-shelf-section={section.id} className="absolute inset-x-0" style={{ top }}>
            {heading(section)}
            <SectionBody
              entries={section.entries.slice(start, end)}
              held={outside ? { entry: held.entry, top: row * view.metrics.pitch - offset } : null}
              style={{ position: "relative", top: offset }}
              layout={layout}
              fit={fit}
              size={size}
              {...cards}
            />
          </section>
        );
      })}
    </div>
  );
}

/** Where the entry is now: in the section it was in, or, once its book has moved, wherever else it stands. */
function findEntry(sections: ShelfSection[], at: { section: string; entry: string }) {
  const within = (section: number) => {
    const { entries } = sections[section]!;
    const index = entries.findIndex((entry) => entryKey(entry) === at.entry);
    return index < 0 ? null : { section, index, entry: entries[index]! };
  };
  const same = sections.findIndex(({ id }) => id === at.section);
  const found = same < 0 ? null : within(same);
  if (found) return found;
  for (const section of sections.keys()) {
    const elsewhere = within(section);
    if (elsewhere) return elsewhere;
  }
  return null;
}

/** A section's name and how many it holds. Pressed, it shows that section alone; pressed there, all of them again. */
function SectionHeading({
  section,
  narrowed,
  onNarrow,
}: {
  section: ShelfSection;
  narrowed: boolean;
  onNarrow?: (section: string | null) => void;
}) {
  const { t } = useTranslation("shelf");
  const { label, entries } = section;
  const words = (
    <>
      {narrowed && <CaretLeft size={12} weight="regular" aria-hidden="true" className="shrink-0 rtl:rotate-180" />}
      <span className="min-w-0 truncate">{label}</span>
      <span className="shrink-0 font-normal tabular-nums text-fg-subtle">{formatNumber(entries.length)}</span>
    </>
  );
  return (
    <Eyebrow as="h2" data-shelf-label="" className="mb-4 flex">
      {onNarrow ? (
        // oxlint-disable-next-line react/forbid-elements -- the heading itself is the control, in the heading's own type
        <button
          type="button"
          // Named by its own words, as the heading it is; what pressing it does is said after them.
          aria-description={narrowed ? t("groupSection.showAll") : t("groupSection.showOnly", { label })}
          className="touch-target flex min-w-0 items-baseline gap-1.5 rounded-control transition-colors hover:text-fg focus-ring"
          onClick={() => onNarrow(narrowed ? null : section.id)}
        >
          {words}
        </button>
      ) : (
        <span className="flex min-w-0 items-baseline gap-1.5">{words}</span>
      )}
    </Eyebrow>
  );
}
