/**
 * Books by their covers and names with what becomes of each file, for the
 * sync page: a few under one another, or all of them in a dialog of their own,
 * however many there are.
 */
import { useAtomValue } from "jotai";
import { useMemo, useState, type ReactNode } from "react";
import { Button, Dialog, ScrollArea, VirtualRows } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { BookFace, libraryBooksAtom } from "@/features/library";
import type { SyncBookBacklogRow } from "@/features/sync";
import { formatBytes, useTranslation } from "@/i18n";
import { bookLineText } from "../lib/sync-overview-text";

/** The file going up right now; no fraction while its first part is on its way. */
export type MovingBook = { bookId: string; fraction: number | null };

/** What the shelf knows of the books in the backlog, or their title alone. */
export function useBookFaces() {
  const books = useAtomValue(libraryBooksAtom);
  const byId = useMemo(() => new Map(books.map((book) => [book.id, book])), [books]);
  return (row: SyncBookBacklogRow) => byId.get(row.bookId) ?? { title: row.title, coverUrl: null };
}

type BookLineProps = {
  row: SyncBookBacklogRow;
  face: { title: string; coverUrl: string | null };
  line: string;
};

function BookLine({ row, face, line }: BookLineProps) {
  return (
    <div className="flex items-center gap-3.5">
      <BookFace book={face} className="h-12 w-8 shrink-0 rounded-fine font-serif text-2xl" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-serif text-base leading-6 text-fg">{row.title}</p>
        <p className="font-sans text-caption text-fg-muted tabular-nums">{line}</p>
      </div>
    </div>
  );
}

type SyncBookListProps = {
  rows: readonly SyncBookBacklogRow[];
  transport: boolean;
  label: string;
  className?: string;
};

/** Books listed on the page before the rest move to the dialog. */
const LISTED = 5;

/** The books whose files wait for something other than their turn, each with its reason. */
export function SyncBookList({ rows, transport, label, className }: SyncBookListProps) {
  const { t } = useTranslation("settings");
  const faceOf = useBookFaces();
  const listed = rows.length > LISTED + 1 ? rows.slice(0, LISTED) : rows;
  return (
    <div className={className}>
      <ul aria-label={label} className="space-y-4">
        {listed.map((row) => (
          <li key={row.bookId}>
            <BookLine row={row} face={faceOf(row)} line={bookLineText(t, row, { transport, moving: null })} />
          </li>
        ))}
      </ul>
      {rows.length > listed.length && (
        <AllBooks rows={rows} moving={null} transport={transport} title={label} className="mt-3">
          {t("dataSync.overview.more", { count: rows.length - listed.length })}
        </AllBooks>
      )}
    </div>
  );
}

type AllBooksProps = {
  rows: readonly SyncBookBacklogRow[];
  moving: MovingBook | null;
  transport: boolean;
  /** The dialog's title. */
  title: string;
  /** What opens it. */
  children: ReactNode;
  className?: string;
};

/** Every one of the books, in a dialog behind a few words. */
export function AllBooks({ rows, moving, transport, title, children, className }: AllBooksProps) {
  const { t } = useTranslation("settings");
  const faceOf = useBookFaces();
  const [open, setOpen] = useState(false);
  const bytes = rows.reduce((sum, row) => sum + (row.byteSize ?? 0), 0);
  return (
    <>
      <Button
        variant="link"
        size="sm"
        className={cn("underline decoration-border-strong underline-offset-4", className)}
        onClick={() => setOpen(true)}
      >
        {children}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title} bounded>
        <p className="-mt-1 mb-4 font-sans text-label text-fg-muted tabular-nums">
          {t("dataSync.overview.booksInAll", { count: rows.length, size: formatBytes(bytes) })}
        </p>
        <ScrollArea aria-label={title} className="-mr-3 min-h-0 flex-1 pr-3">
          <VirtualRows
            rows={rows.map((row) => ({
              key: row.bookId,
              size: 64,
              content: (
                <div className="pb-4">
                  <BookLine
                    row={row}
                    face={faceOf(row)}
                    line={bookLineText(t, row, { transport, moving: row.bookId === moving?.bookId ? moving : null })}
                  />
                </div>
              ),
            }))}
          />
        </ScrollArea>
      </Dialog>
    </>
  );
}
