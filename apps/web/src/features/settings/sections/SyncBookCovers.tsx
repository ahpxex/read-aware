/**
 * The books on their way up, as their covers: pale while a file waits, filling
 * with its color as it goes, in full color once it is there. Pointing at one
 * (or focusing or tapping it) names it in the line beneath.
 */
import { useState } from "react";
import { cn } from "@read-aware/ui/cn";
import { BookFace } from "@/features/library";
import type { SyncBookBacklogRow } from "@/features/sync";
import { formatBytes, useTranslation } from "@/i18n";
import { useCoverPlaces } from "../hooks/useCoverPlaces";
import { coversInSight, type UploadShelf } from "../lib/sync-overview";
import { bookLineText } from "../lib/sync-overview-text";
import { AllBooks, useBookFaces, type MovingBook } from "./SyncBookList";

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
      className="relative block aspect-[2/3] w-full rounded-fine focus-visible:ring-1 focus-visible:ring-fg focus-visible:ring-offset-2 focus-visible:ring-offset-paper focus-visible:outline-none"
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
  const { gridRef, places } = useCoverPlaces();
  const [pointedId, setPointedId] = useState<string | null>(null);
  const { sent, waiting, more } = coversInSight(shelf, moving?.bookId ?? null, places);

  const uploaded = (row: SyncBookBacklogRow) =>
    [row.byteSize === null ? null : formatBytes(row.byteSize), t("dataSync.overview.bookUploaded")]
      .filter(Boolean)
      .join(" · ");
  const movingOf = (row: SyncBookBacklogRow) => (row.bookId === moving?.bookId ? moving : null);
  const covers = [
    ...sent.map((row) => ({ row, waits: false, share: 0, line: uploaded(row) })),
    ...waiting.map((row) => ({
      row,
      waits: true,
      share: movingOf(row)?.fraction ?? 0,
      line: bookLineText(t, row, { transport, moving: movingOf(row) }),
    })),
  ];
  const named =
    covers.find(({ row }) => row.bookId === pointedId) ?? covers.find(({ row }) => row.bookId === moving?.bookId);

  return (
    <div className="mt-5">
      <ul
        ref={gridRef}
        aria-label={t("dataSync.overview.uploads")}
        className="grid grid-cols-[repeat(auto-fill,minmax(3.25rem,1fr))] gap-2.5"
        onPointerLeave={() => setPointedId(null)}
      >
        {covers.map((cover) => (
          <li key={cover.row.bookId}>
            <Cover {...cover} face={faceOf(cover.row)} onPoint={() => setPointedId(cover.row.bookId)} />
          </li>
        ))}
        {more > 0 && (
          <li className="flex aspect-[2/3] items-center justify-center">
            <AllBooks
              rows={shelf.queue}
              moving={moving}
              transport={transport}
              title={t("dataSync.overview.waitingBooks")}
              className="h-auto px-0 text-center text-caption text-balance whitespace-normal"
            >
              {t("dataSync.overview.more", { count: more })}
            </AllBooks>
          </li>
        )}
      </ul>
      {/* The line says what a cover's own name says. */}
      <p
        aria-hidden="true"
        className={cn("mt-3 min-h-5 font-sans text-label text-fg-muted tabular-nums", named && "truncate")}
      >
        {named ? (
          <>
            <span className="text-fg">{named.row.title}</span> · {named.line}
          </>
        ) : (
          waiting.length > 0 && t("dataSync.overview.coversHint")
        )}
      </p>
    </div>
  );
}
