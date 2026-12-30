/**
 * The books on their way up, as their covers: pale while a file waits, filling
 * with its color as it goes, in full color once it is there. Pointing at one
 * (or focusing or tapping it) names it in the line beneath. A long queue shows
 * its first rows, and all of it in the same grid when asked.
 */
import { useState, type MouseEvent } from "react";
import { VirtualRows } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { BookFace } from "@/features/library";
import type { SyncBookBacklogRow } from "@/features/sync";
import { formatBytes, useTranslation } from "@/i18n";
import { useCoverPlaces } from "../hooks/useCoverPlaces";
import { useUnfold } from "../hooks/useUnfold";
import { coversInSight, coversUnfolded, type UploadShelf } from "../lib/sync-overview";
import { bookLineText } from "../lib/sync-overview-text";
import { useBookFaces } from "./SyncBookList";
import { UnfoldButton, UnfoldFoot } from "./SyncUnfold";

/** The file going up right now; no fraction while its first part is on its way. */
export type MovingBook = { bookId: string; fraction: number | null };

type SyncBookCoversProps = {
  shelf: UploadShelf;
  moving: MovingBook | null;
  transport: boolean;
};

type CoverProps = {
  row: SyncBookBacklogRow;
  face: { title: string; coverUrl: string | null };
  line: string;
  waits: boolean;
  /** How much of the file has gone up, 0 to 1. */
  share: number;
  onPoint: () => void;
};

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(3.25rem,1fr))] gap-2.5";
const COVER = "h-full w-full rounded-fine font-serif text-2xl";
const RISE = "transition-[translate] duration-300 ease-linear motion-reduce:transition-none";

function Cover({ row, face, line, waits, share, onPoint }: CoverProps) {
  const rest = 100 - share * 100;
  return (
    // oxlint-disable-next-line react/forbid-elements -- a book's cover, which names the book
    <button
      type="button"
      aria-label={`${row.title}, ${line}`}
      onPointerEnter={onPoint}
      onFocus={onPoint}
      onClick={onPoint}
      className="relative block aspect-[2/3] w-full scroll-mb-14 rounded-fine focus-visible:ring-1 focus-visible:ring-fg focus-visible:ring-offset-2 focus-visible:ring-offset-paper focus-visible:outline-none"
    >
      <BookFace
        book={face}
        className={cn(
          COVER,
          "transition-[opacity,filter] duration-500 motion-reduce:transition-none",
          waits && "opacity-35 grayscale",
        )}
      />
      {waits && share > 0 && (
        // The window slides up and the cover in it slides back as much: the
        // color rises while the compositor does the work, with no frame repainted.
        <span aria-hidden="true" className="absolute inset-0 overflow-hidden rounded-fine">
          <span className={cn("absolute inset-0 overflow-hidden", RISE)} style={{ translate: `0 ${rest}%` }}>
            <span className={cn("absolute inset-0", RISE)} style={{ translate: `0 -${rest}%` }}>
              <BookFace book={face} className={COVER} />
            </span>
          </span>
        </span>
      )}
      {/* A dark cover, faded, would be lost on dark paper. */}
      <span aria-hidden="true" className="absolute inset-0 rounded-fine ring-1 ring-fg/10 ring-inset" />
    </button>
  );
}

export function SyncBookCovers({ shelf, moving, transport }: SyncBookCoversProps) {
  const { t } = useTranslation("settings");
  const faceOf = useBookFaces();
  const { gridRef, columns, places, rowHeight } = useCoverPlaces();
  const { open, toggle, listRef, toggleRef } = useUnfold();
  /** Sent covers that were out of sight when the reader unfolded the grid. */
  const [passed, setPassed] = useState(0);
  const [pointedId, setPointedId] = useState<string | null>(null);

  const movingId = moving?.bookId ?? null;
  const { sent, waiting, more } = open
    ? coversUnfolded(shelf, movingId, passed)
    : coversInSight(shelf, movingId, places);
  const covers = [...sent, ...waiting];
  const total = covers.length + more;
  const below = covers.slice(places);

  const unfold = (event: MouseEvent) => {
    setPassed(shelf.sent.length - sent.length);
    toggle(event);
  };

  const movingOf = (row: SyncBookBacklogRow) => (row.bookId === movingId ? moving : null);
  const lineOf = (row: SyncBookBacklogRow, waits: boolean) =>
    waits
      ? bookLineText(t, row, { transport, moving: movingOf(row) })
      : [row.byteSize === null ? null : formatBytes(row.byteSize), t("dataSync.overview.bookUploaded")]
          .filter(Boolean)
          .join(" · ");
  const cover = (index: number) => {
    const row = covers[index]!;
    const waits = index >= sent.length;
    return (
      <div key={row.bookId} role="listitem" aria-setsize={total} aria-posinset={index + 1}>
        <Cover
          row={row}
          face={faceOf(row)}
          line={lineOf(row, waits)}
          waits={waits}
          share={(waits && movingOf(row)?.fraction) || 0}
          onPoint={() => setPointedId(row.bookId)}
        />
      </div>
    );
  };

  const pointed = covers.findIndex((row) => row.bookId === pointedId);
  const namedAt = pointed >= 0 ? pointed : covers.findIndex((row) => row.bookId === movingId);
  const named = covers[namedAt];

  return (
    // The line under the covers is empty most of the time, so what follows stands a little closer.
    <div ref={listRef} className={cn("mt-5 scroll-mt-24", below.length === 0 && "-mb-2")}>
      <div role="list" aria-label={t("dataSync.overview.uploads")} onPointerLeave={() => setPointedId(null)}>
        <div ref={gridRef} className={GRID}>
          {covers.slice(0, places).map((_, index) => cover(index))}
          {more > 0 && (
            <div role="listitem" className="flex aspect-[2/3] items-center justify-center">
              <UnfoldButton
                ref={toggleRef}
                open={false}
                onClick={unfold}
                className="text-center text-caption text-balance whitespace-normal"
              >
                {t("dataSync.overview.more", { count: more })}
              </UnfoldButton>
            </div>
          )}
        </div>
        {below.length > 0 && (
          <div className="ra-motion-fade-in">
            <VirtualRows
              rows={Array.from({ length: Math.ceil(below.length / columns) }, (_, row) => {
                const start = places + row * columns;
                return {
                  key: covers[start]!.bookId,
                  size: rowHeight,
                  content: (
                    <div className={cn(GRID, "pt-2.5")}>
                      {covers.slice(start, start + columns).map((_, index) => cover(start + index))}
                    </div>
                  ),
                };
              })}
            />
          </div>
        )}
      </div>
      <UnfoldFoot open={below.length > 0}>
        {/* The line says what a cover's own name says. */}
        <p
          aria-hidden="true"
          className={cn(
            "min-h-5 min-w-0 flex-1 font-sans text-label text-fg-muted tabular-nums",
            // At the window's edge it can take a second line without moving anything.
            named && (below.length > 0 ? "line-clamp-2 sm:line-clamp-1" : "truncate"),
          )}
        >
          {named && (
            <>
              <span className="text-fg">{named.title}</span> · {lineOf(named, namedAt >= sent.length)}
            </>
          )}
        </p>
        {below.length > 0 && (
          <UnfoldButton ref={toggleRef} open onClick={toggle} className="shrink-0">
            {t("dataSync.overview.fewer")}
          </UnfoldButton>
        )}
      </UnfoldFoot>
    </div>
  );
}
