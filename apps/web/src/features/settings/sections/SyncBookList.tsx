/**
 * Books by their covers and names with what becomes of each file, for the
 * sync page: a few under one another, and the rest under them when asked for,
 * however many there are.
 */
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { VirtualRows } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { BookFace, libraryBooksAtom } from "@/features/library";
import type { SyncBookBacklogRow } from "@/features/sync";
import { useTranslation } from "@/i18n";
import { useUnfold } from "../hooks/useUnfold";
import { bookLineText } from "../lib/sync-overview-text";
import { UnfoldButton, UnfoldFoot } from "./SyncUnfold";

/** What the shelf knows of the books in the backlog, or their title alone. */
export function useBookFaces() {
  const books = useAtomValue(libraryBooksAtom);
  const byId = useMemo(() => new Map(books.map((book) => [book.id, book])), [books]);
  return (row: SyncBookBacklogRow) => byId.get(row.bookId) ?? { title: row.title, coverUrl: null };
}

type SyncBookListProps = {
  rows: readonly SyncBookBacklogRow[];
  transport: boolean;
  label: string;
  className?: string;
};

/** Books listed before the reader asks for the rest. */
const LISTED = 5;
/** A book's line with the space above it, in px. */
const LINE_PX = 64;

/** The books whose files wait for something other than their turn, each with its reason. */
export function SyncBookList({ rows, transport, label, className }: SyncBookListProps) {
  const { t } = useTranslation("settings");
  const faceOf = useBookFaces();
  const { open, toggle, listRef, toggleRef } = useUnfold();
  const long = rows.length > LISTED + 1;
  const listed = long ? rows.slice(0, LISTED) : rows;

  const line = (row: SyncBookBacklogRow, index: number) => (
    <div
      key={row.bookId}
      role="listitem"
      aria-setsize={rows.length}
      aria-posinset={index + 1}
      className={cn("flex items-center gap-3.5", index > 0 && "pt-4")}
    >
      <BookFace book={faceOf(row)} className="h-12 w-8 shrink-0 rounded-fine font-serif text-2xl" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-serif text-base leading-6 text-fg">{row.title}</p>
        <p className="font-sans text-caption text-fg-muted tabular-nums">
          {bookLineText(t, row, { transport, moving: null })}
        </p>
      </div>
    </div>
  );

  return (
    <div ref={listRef} className={cn("scroll-mt-6", className)}>
      <div role="list" aria-label={label}>
        {listed.map(line)}
        {long && open && (
          <div className="ra-motion-fade-in">
            <VirtualRows
              rows={rows.slice(LISTED).map((row, index) => ({
                key: row.bookId,
                size: LINE_PX,
                content: line(row, LISTED + index),
              }))}
            />
          </div>
        )}
      </div>
      {long && (
        <UnfoldFoot open={open}>
          <UnfoldButton ref={toggleRef} open={open} onClick={toggle}>
            {open ? t("dataSync.overview.fewer") : t("dataSync.overview.more", { count: rows.length - listed.length })}
          </UnfoldButton>
        </UnfoldFoot>
      )}
    </div>
  );
}
