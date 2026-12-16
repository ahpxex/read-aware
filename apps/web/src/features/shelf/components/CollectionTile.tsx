import type { CSSProperties } from "react";
import { CaretRight, FolderSimple } from "@phosphor-icons/react";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "../../../i18n";
import { useBookDropTarget } from "../hooks/useBookDropTarget";
import { COLLECTION_STACK_DEPTH, type CollectionTileData } from "../lib/collection-tile-data";
import type { ShelfLayout } from "../lib/shelf-view";
import { PluginContextMenu } from "../../plugins/components/PluginContextMenu";
import { BookCoverPlaceholder } from "./BookCoverPlaceholder";

type CollectionTileProps = {
  data: CollectionTileData;
  layout: ShelfLayout;
  onOpen: () => void;
  /** Books dragged from the shelf were dropped on this collection. */
  onDropBooks?: (ids: string[]) => void;
};

/**
 * Member covers stacked as a small pile, each whole at the book aspect. Fewer
 * members make a shallower pile, never an empty slot; an empty collection
 * shows a folder glyph in the same footprint. Grid tiles have a band around
 * the stack and reveal details on the front cover when fanned out.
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
      // The cards and the band's fold share one step, including while the stack fans out.
      className={cn(
        "absolute inset-0 isolate [--stack-step:5%]",
        !compact && "pointer-fine:group-hover:[--stack-step:10%] pointer-fine:group-focus-within:[--stack-step:10%]",
      )}
      style={{ "--cover-size": `calc(100% - ${depth} * var(--stack-step))` } as CSSProperties}
    >
      {!compact && <StackBand name={data.name} count={count} folded={depth > 0} />}
      {cards.length === 0 && (
        <div
          className={cn(
            "absolute inset-0 flex items-center justify-center overflow-hidden rounded-mark border border-border bg-fill text-fg-subtle",
            active && "ring-2 ring-fg",
          )}
        >
          <FolderSimple
            className={compact ? undefined : "absolute top-1/3 -translate-y-1/2"}
            size={compact ? 18 : 24}
            weight="regular"
            aria-hidden="true"
          />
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

/** The expanded details replace the band on hover or focus. */
function StackVeil({ name, count, titles }: { name: string; count: string; titles: string[] }) {
  return (
    <div
      className={cn(
        VEIL,
        "hidden flex-col justify-between p-3 opacity-0 transition-all pointer-fine:flex pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100",
      )}
    >
      <div className="min-w-0">
        {/* The band already supplies the button's accessible name. */}
        <span
          aria-hidden="true"
          className="line-clamp-3 font-serif text-sm font-medium leading-tight break-words text-white/95"
        >
          {name}
        </span>
        <span className="mt-1 block font-sans text-[11px] tabular-nums text-white/70">{count}</span>
      </div>
      {titles.length > 0 && (
        <ul className="min-w-0 space-y-0.5">
          {titles.map((title, index) => (
            <li key={index} className="truncate font-sans text-[11px] text-white/70">
              {title}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const BAND_PAPER =
  "border-y border-border-strong bg-fill dark:bg-surface shadow-[0_2px_4px,inset_5px_0_5px_-5px,inset_-5px_0_5px_-5px] shadow-black/20";

/** Equal percentage offsets on the 2:3 covers give the side fold a rise of 1.5px per pixel. */
function StackBand({ name, count, folded }: { name: string; count: string; folded: boolean }) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 bottom-[12%] z-10 flex",
        "transition-opacity motion-reduce:transition-none pointer-fine:group-hover:opacity-0 pointer-fine:group-focus-within:opacity-0",
      )}
    >
      <div
        className={cn(
          BAND_PAPER,
          "relative z-1 w-[var(--cover-size)] shrink-0 px-2 py-1.5 text-center text-fg pointer-fine:py-2.5",
          "transition-[width] duration-200 ease-out motion-reduce:transition-none",
        )}
      >
        <span className="block truncate font-serif text-xs font-medium leading-tight tracking-wide pointer-fine:text-sm">
          {name}
        </span>
        <span className="mt-0.5 block font-sans text-[10px] tabular-nums text-fg-muted pointer-fine:hidden">
          {count}
        </span>
      </div>
      {folded && (
        <span
          aria-hidden="true"
          className={cn(BAND_PAPER, "origin-left flex-1 [transform:matrix(1,-1.5,0,1,0,0)] brightness-75")}
        />
      )}
    </div>
  );
}

/**
 * A collection rendered as a shelf peer — a stack of its covers on exactly a
 * book's footprint, with its name across the front cover. Opens
 * the collection on click; accepts book drags from the shelf as a drop target.
 */
export function CollectionTile({ data, layout, onOpen, onDropBooks }: CollectionTileProps) {
  const { t } = useTranslation("shelf");
  const countLabel = t("books", { count: data.count });
  const { over: dragOver, dropProps } = useBookDropTarget(onDropBooks);

  if (layout === "list") {
    return (
      <div className="flex min-w-0 items-center">
        {/* oxlint-disable-next-line react/forbid-elements -- collection list row that is also a drop target */}
        <button
          type="button"
          onClick={onOpen}
          {...dropProps}
          className={cn(
            "group flex min-w-0 flex-1 items-center gap-4 rounded-control px-2 py-2 text-left transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
            dragOver && "bg-fg/5 ring-1 ring-fg",
          )}
        >
          <div className="relative h-16 w-11 shrink-0">
            <CoverStack data={data} count={countLabel} compact />
          </div>
          <div className="min-w-0 flex-1">
            <span className="block truncate font-serif text-sm font-medium text-fg">{data.name}</span>
            <span className="mt-0.5 block font-sans text-[13px] tabular-nums text-fg-muted">{countLabel}</span>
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
        className="group flex w-full flex-col text-left focus-visible:outline-none"
      >
        {/* Exactly a book cover's footprint, so the grid stays aligned. */}
        <div className="relative aspect-[2/3] w-full">
          <CoverStack data={data} count={countLabel} active={dragOver} />
        </div>
      </button>
      <PluginContextMenu input={{ surface: "collection", collection: data }} className="absolute right-1 top-1" />
    </div>
  );
}
