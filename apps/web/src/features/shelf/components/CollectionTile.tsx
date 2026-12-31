import type { CSSProperties } from "react";
import { CaretRight, FolderSimple } from "@phosphor-icons/react";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { useBookDropTarget } from "../hooks/useBookDropTarget";
import { COLLECTION_STACK_DEPTH, type CollectionTileData } from "../lib/collection-tile-data";
import type { ShelfLayout } from "../lib/shelf-view";
import { PluginContextMenu } from "@/features/plugins/components/PluginContextMenu";
import { BookCoverPlaceholder } from "./BookCoverPlaceholder";

type CollectionTileProps = {
  data: CollectionTileData;
  layout: ShelfLayout;
  /** The books beside it have a line of words under them: keep their height. */
  worded?: boolean;
  onOpen: () => void;
  /** Books dragged from the shelf were dropped on this collection. */
  onDropBooks?: (ids: string[]) => void;
};

/**
 * Member covers stacked as a small pile, each whole at the book aspect. Fewer
 * members make a shallower pile, never an empty slot; an empty collection
 * shows a folder glyph in the same footprint. Grid tiles reveal details
 * on the front cover when fanned out.
 */
function CoverStack({
  data,
  count,
  compact = false,
  active = false,
}: {
  data: CollectionTileData;
  count: string;
  compact?: boolean;
  active?: boolean;
}) {
  const cards = data.covers.slice(0, COLLECTION_STACK_DEPTH);
  const depth = Math.max(0, cards.length - 1);
  const front = !compact && <StackVeil name={data.name} count={count} titles={cards.map((cover) => cover.title)} />;
  return (
    <div
      className={cn(
        "absolute inset-0 [--stack-step:5%]",
        !compact && "pointer-fine:group-hover:[--stack-step:10%] pointer-fine:group-focus-within:[--stack-step:10%]",
      )}
      style={{ "--cover-size": `calc(100% - ${depth} * var(--stack-step))` } as CSSProperties}
    >
      {cards.length === 0 && (
        <div
          className={cn(
            "absolute inset-0 flex items-center justify-center overflow-hidden rounded-mark border border-border bg-fill text-fg-subtle",
            active && "ring-2 ring-fg",
          )}
        >
          <FolderSimple size={compact ? 18 : 24} weight="regular" aria-hidden="true" />
          {front}
        </div>
      )}
      {/* Painted back to front so the first member lies on top. */}
      {cards
        .map((cover, index) => (
          <div
            key={cover.id}
            style={{
              left: `calc(${index} * var(--stack-step))`,
              top: `calc(${depth - index} * var(--stack-step))`,
            }}
            className={cn(
              "absolute size-[var(--cover-size)] overflow-hidden rounded-mark bg-fill",
              !compact &&
                depth > 0 &&
                "transition-[left,top,width,height] duration-200 ease-out motion-reduce:transition-none",
              // Cast the shadow up and right, onto the exposed edges of the next cover.
              index < depth && "shadow-[2px_-2px_5px_-1px] shadow-stone-950/30",
              index === 0 && active && "ring-2 ring-fg",
            )}
          >
            <div className="h-full w-full" aria-hidden="true">
              {cover.coverUrl ? (
                <img src={cover.coverUrl} alt="" draggable={false} className="h-full w-full object-cover" />
              ) : (
                <BookCoverPlaceholder
                  title={cover.title}
                  author={cover.author}
                  format={cover.format}
                  compact={compact}
                />
              )}
            </div>
            {/* A stronger neutral tint at each depth keeps even plain covers distinct from the shelf. */}
            {index > 0 && (
              <span
                className={cn(
                  "pointer-events-none absolute inset-0",
                  index === 1 ? "bg-stone-500/40" : "bg-stone-500/70",
                )}
              />
            )}
            {!compact && index > 0 && <span className={VEIL} />}
            {index === 0 && front}
          </div>
        ))
        .reverse()}
    </div>
  );
}

/** The hover veil, the same dimming a book cover takes under its details. */
const VEIL =
  "pointer-events-none absolute inset-0 bg-stone-950/0 transition-colors pointer-fine:group-hover:bg-stone-950/75 pointer-fine:group-focus-within:bg-stone-950/75";

/** Touch has no hover, so keep the name and count at the foot of the front cover. */
function StackVeil({ name, count, titles }: { name: string; count: string; titles: string[] }) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 bottom-0 bg-stone-950/70 px-2 py-1.5 font-sans",
        "pointer-fine:inset-0 pointer-fine:flex pointer-fine:flex-col pointer-fine:justify-between pointer-fine:bg-stone-950/75 pointer-fine:p-3",
        "pointer-fine:opacity-0 transition-opacity pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100",
      )}
    >
      <div className="min-w-0">
        <span className="line-clamp-1 text-caption font-medium leading-tight break-words text-white/95 pointer-fine:line-clamp-3 pointer-fine:text-sm">
          {name}
        </span>
        <span className="mt-0.5 block text-eyebrow tabular-nums text-white/70 pointer-fine:mt-1 pointer-fine:text-eyebrow">
          {count}
        </span>
      </div>
      {titles.length > 0 && (
        <ul className="hidden min-w-0 space-y-0.5 pointer-fine:block">
          {titles.map((title, index) => (
            <li key={index} className="truncate text-eyebrow text-white/70">
              {title}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A collection rendered as a shelf peer — a stack of its covers on exactly a
 * book's footprint. Opens the collection on click and accepts book drops.
 */
export function CollectionTile({ data, layout, worded = false, onOpen, onDropBooks }: CollectionTileProps) {
  const { t } = useTranslation("shelf");
  const countLabel = t("books", { count: data.count });
  const { over: dragOver, dropProps } = useBookDropTarget(onDropBooks);

  if (layout === "list") {
    return (
      <div className="-mx-2 flex min-w-0 items-center">
        {/* oxlint-disable-next-line react/forbid-elements -- collection list row that is also a drop target */}
        <button
          type="button"
          onClick={onOpen}
          {...dropProps}
          className={cn(
            "group flex min-w-0 flex-1 items-center gap-4 rounded-control px-2 py-2 text-left transition-colors hover:bg-fg/5 focus-ring",
            dragOver && "bg-fg/5 ring-1 ring-fg",
          )}
        >
          <div className="relative h-16 w-11 shrink-0">
            <CoverStack data={data} count={countLabel} compact />
          </div>
          <div className="min-w-0 flex-1">
            <span className="block truncate font-sans text-sm font-medium text-fg">{data.name}</span>
            <span className="mt-0.5 block font-sans text-label tabular-nums text-fg-muted">{countLabel}</span>
          </div>
          <CaretRight size={16} weight="regular" aria-hidden="true" className="shrink-0 text-fg-subtle" />
        </button>
        <PluginContextMenu input={{ surface: "collection", collection: data }} />
      </div>
    );
  }

  return (
    <div className="relative w-full max-w-32 justify-self-start sm:max-w-36 lg:max-w-44">
      {/* oxlint-disable-next-line react/forbid-elements -- collection cover card that is also a drop target */}
      <button
        type="button"
        onClick={onOpen}
        {...dropProps}
        className="group flex w-full flex-col rounded-mark text-left focus-ring"
      >
        {/* Exactly a book cover's footprint, so the grid stays aligned. */}
        <div className="relative aspect-[2/3] w-full">
          <CoverStack data={data} count={countLabel} active={dragOver} />
        </div>
        {worded && <span className="mt-2 h-4" />}
      </button>
      <PluginContextMenu input={{ surface: "collection", collection: data }} className="absolute right-1 top-1" />
    </div>
  );
}
