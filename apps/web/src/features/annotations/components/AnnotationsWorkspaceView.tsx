/**
 * The highlights & notes page: every book's marks in one place. A wide screen
 * lists the marked books down the left edge (every book first), the way the
 * Agent page docks its threads; a phone picks the book from a menu instead.
 * Either way the marks take the shared filters and search (`MarksBrowser`),
 * and list by chapter for one book, by book for all of them. In a header that
 * shows the page's title, the title is that menu and the filters in one, the
 * header's search looks through the marks, and the page is the list alone.
 * A row opens the book at its passage; a chapter's questions open with the
 * book's conversation beside it.
 *
 * Pure presentation: the observation, the contents read, opening and deleting
 * belong to the container (`useAnnotationsWorkspace`).
 */
import type { ReactNode } from "react";
import { Books, DownloadSimple, Export } from "@phosphor-icons/react";
import { Body, IconButton, ScrollArea, Select } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { usePhoneViewport } from "@read-aware/ui/media";
import { formatNumber, useTranslation } from "@/i18n";
import { PageTitle } from "@/features/navigation";
import type { LibraryBook } from "@/features/library";
import {
  MarksBrowser,
  ReaderNotesList,
  WINDOWED_FROM,
  type ChapterAnchor,
  type MarksFilter,
  type NotesListQuestions,
} from "@/features/reader";
import type { BookMarks, Mark } from "../lib/marks-by-book";

/**
 * The wide page's reading column: at most 48rem, and never closer than two
 * rem to the section's sides. The list's column is a step wider on each side,
 * where the notes list insets its rows.
 */
const COLUMN = "mx-auto w-[min(48rem,calc(100%-4rem))]";
const LIST_COLUMN = "mx-auto w-[min(50rem,calc(100%-2rem))]";

/** Tells a book from a kind of mark among the title's choices. */
const BOOK_VALUE = "book:";

export type AnnotationsWorkspaceViewProps = {
  /**
   * The app header shows the page's title, opens its search, and has the
   * import and the export in its menu. The title names a book or a kind of
   * mark, so `filter` is "all" while a book is selected.
   */
  titleInHeader?: boolean;
  books: BookMarks<LibraryBook>[];
  selectedBookId: string | null;
  /** The shown book's library record, which outlasts its last mark; null when it left the library. */
  selectedBook?: LibraryBook | null;
  onSelectBook: (bookId: string | null) => void;
  isLoading: boolean;
  loadFailed: boolean;
  loadErrorCode?: string;
  onRetry: () => void;
  chapters: ChapterAnchor[];
  filter: MarksFilter;
  onFilterChange: (filter: MarksFilter) => void;
  query: string;
  onQueryChange: (query: string) => void;
  /** With the title in the header: the header's search shows its field there. */
  searchOpen?: boolean;
  onCloseSearch?: () => void;
  onOpenPassage: (bookId: string, cfi: string) => void;
  onDelete: (id: string) => void;
  /** How the questions asked about the books open and go; their read failure shows above the list. */
  questions: NotesListQuestions;
  /** Opens the import from other reading apps; absent where files cannot be picked. */
  onImport?: () => void;
  /** Saves what the page lists as a file. */
  onExport?: () => void;
  /** One is being prepared or saved. */
  exporting?: boolean;
};

export function AnnotationsWorkspaceView({
  titleInHeader = false,
  books,
  selectedBookId,
  selectedBook = null,
  onSelectBook,
  isLoading,
  loadFailed,
  loadErrorCode,
  onRetry,
  chapters,
  filter,
  onFilterChange,
  query,
  onQueryChange,
  searchOpen = false,
  onCloseSearch = () => {},
  onOpenPassage,
  onDelete,
  questions,
  onImport,
  onExport,
  exporting = false,
}: AnnotationsWorkspaceViewProps) {
  const { t } = useTranslation("reader");
  const isPhone = usePhoneViewport();
  const selected = selectedBookId ? books.find((entry) => entry.bookId === selectedBookId) : undefined;
  const titleOf = (entry: BookMarks<LibraryBook>) => entry.book?.title ?? t("marks.removedBook");
  const allMarks = books.flatMap((entry) => entry.marks);
  // A book whose last mark was just deleted keeps the page on it (now empty)
  // rather than jumping elsewhere under the reader's pointer.
  const scopeMarks = selectedBookId ? (selected?.marks ?? []) : allMarks;
  // Its title from the library, so a book whose last mark went keeps its name.
  const selectedTitle = selectedBook?.title ?? (selected ? titleOf(selected) : t("marks.removedBook"));
  const heading = selectedBookId ? selectedTitle : t("marks.allBooks");
  // The browser says once that the questions could not be read, not each book's list.
  const listedQuestions: NotesListQuestions = { onOpen: questions.onOpen, onDelete: questions.onDelete };
  const titleChooses = isPhone && titleInHeader;
  const importButton = onImport && (
    <IconButton
      icon={<DownloadSimple size={18} aria-hidden="true" />}
      label={t("marks.import.action")}
      title={t("marks.import.action")}
      onClick={onImport}
    />
  );
  const exportButton = onExport && (
    <IconButton
      // Beside the import on a phone; above the list's search, in line with it, elsewhere.
      size={isPhone ? "md" : "sm"}
      icon={<Export size={isPhone ? 18 : 16} aria-hidden="true" />}
      label={t("marks.export.action")}
      title={t("marks.export.action")}
      disabled={exporting || isLoading || loadFailed || scopeMarks.length === 0}
      onClick={onExport}
    />
  );

  const browser = (
    <MarksBrowser
      className="min-h-0 flex-1"
      // The notes list insets its rows (for their hover surface) by two steps.
      // On a phone the list is pulled out by the same, to the screen's edges,
      // so the marks' rules sit on the filters' edge. On a wide screen the list
      // scrolls the section's whole width, its scrollbar at the window's edge,
      // and centres a column two steps wider than the filters' instead; a
      // gutter as wide as the scrollbar on the other side keeps that column
      // centred on the section, so it stays under the filters.
      filtersClassName={isPhone ? undefined : COLUMN}
      listClassName={cn(
        "scroll-pb-[var(--ra-safe-bottom)]",
        isPhone ? "-mx-4" : "[scrollbar-gutter:stable_both-edges]",
      )}
      listContentClassName={cn("pb-[var(--ra-safe-bottom)]", !isPhone && LIST_COLUMN)}
      controls={!titleChooses}
      marks={scopeMarks}
      isLoading={isLoading}
      loadFailed={loadFailed}
      loadErrorCode={loadErrorCode}
      onRetry={onRetry}
      partialFailure={questions.failure ? { description: questions.failure, onRetry: questions.onRetry } : null}
      filter={filter}
      onFilterChange={onFilterChange}
      query={query}
      onQueryChange={onQueryChange}
      emptyMessage={t("marks.empty")}
    >
      {(shown) =>
        selectedBookId ? (
          <ReaderNotesList
            annotations={shown}
            tocEntries={chapters}
            onNavigate={(cfi) => onOpenPassage(selectedBookId, cfi)}
            onDelete={onDelete}
            questions={listedQuestions}
          />
        ) : (
          <MarksByBook
            books={books}
            shown={shown}
            titleOf={titleOf}
            onSelectBook={onSelectBook}
            questions={listedQuestions}
            {...{ onOpenPassage, onDelete }}
          />
        )
      }
    </MarksBrowser>
  );

  if (isPhone) {
    const bookScopes = [
      ...books.map((entry) => ({ value: entry.bookId, label: titleOf(entry), count: entry.marks.length })),
      // The shown book stays choosable after its last mark went.
      ...(selectedBookId && !selected ? [{ value: selectedBookId, label: selectedTitle, count: 0 }] : []),
    ];
    if (titleChooses) {
      const highlights = allMarks.filter((mark) => mark.type === "highlight").length;
      const kinds: { kind: MarksFilter; label: string; count: number }[] = [
        { kind: "all", label: t("marks.allNotes"), count: allMarks.length },
        { kind: "highlight", label: t("marks.highlights"), count: highlights },
        { kind: "note", label: t("marks.notes"), count: allMarks.length - highlights },
      ];
      const shown = selectedBookId ? selectedTitle : kinds.find(({ kind }) => kind === filter)!.label;
      const narrowed = selectedBookId !== null || filter !== "all";
      const countOf = (count: number) => (isLoading || loadFailed ? undefined : count);
      return (
        <div className="ra-motion-page-enter flex h-full min-h-0 flex-col px-6">
          <PageTitle
            page="annotations"
            text={shown}
            choice={
              // Nothing marked yet: nothing to choose between.
              allMarks.length > 0 || narrowed
                ? {
                    label: t("marks.filter"),
                    value: selectedBookId ? `${BOOK_VALUE}${selectedBookId}` : filter,
                    options: [
                      ...kinds.map(({ kind, label, count }) => ({ value: kind, label, count: countOf(count) })),
                      ...bookScopes.map(({ value, label, count }) => ({
                        value: `${BOOK_VALUE}${value}`,
                        label,
                        count: countOf(count),
                        group: t("marks.books"),
                      })),
                    ],
                    onChange: (value) => {
                      const kind = kinds.find((entry) => entry.kind === value)?.kind;
                      onFilterChange(kind ?? "all");
                      onSelectBook(kind ? null : value.slice(BOOK_VALUE.length));
                    },
                  }
                : undefined
            }
            search={{
              open: searchOpen,
              label: t("marks.search"),
              placeholder: narrowed ? t("marks.searchIn", { scope: shown }) : undefined,
              query,
              onQueryChange,
              onClose: onCloseSearch,
              closeLabel: t("marks.closeSearch"),
            }}
          />
          {browser}
        </div>
      );
    }
    return (
      <div className="ra-motion-page-enter flex h-full min-h-0 flex-col px-6 pt-4">
        <div className="mb-3 flex items-end gap-2">
          <Select
            ariaLabel={t("marks.books")}
            className="min-w-0 flex-1"
            value={selectedBookId ?? ""}
            onChange={(value) => onSelectBook(value || null)}
            options={[{ value: "", label: t("marks.allBooks"), count: allMarks.length }, ...bookScopes].map(
              ({ value, label, count }) => ({ value, label, accessory: <Count value={count} /> }),
            )}
          />
          {importButton}
          {exportButton}
        </div>
        {browser}
      </div>
    );
  }

  return (
    <div className="ra-motion-page-enter flex h-full min-h-0">
      <nav aria-label={t("marks.books")} className="flex w-64 shrink-0 flex-col border-r border-border">
        <div className="flex shrink-0 items-center justify-between gap-2 pt-6 pr-3 pb-3 pl-5">
          <h1 className="min-w-0 font-serif text-lg leading-tight text-fg">{t("marks.title")}</h1>
          {importButton}
        </div>
        <ScrollArea className="min-h-0 flex-1 px-2 pb-[calc(1.5rem+var(--ra-safe-bottom))]">
          <ul className="flex flex-col gap-px">
            <BookRow
              active={selectedBookId === null}
              title={t("marks.allBooks")}
              count={isLoading || loadFailed ? null : allMarks.length}
              onSelect={() => onSelectBook(null)}
              icon={<Books size={16} aria-hidden="true" />}
            />
            {books.map((entry) => (
              <BookRow
                key={entry.bookId}
                active={entry.bookId === selectedBookId}
                title={titleOf(entry)}
                count={entry.marks.length}
                onSelect={() => onSelectBook(entry.bookId)}
                icon={<Cover url={entry.book?.coverUrl} />}
              />
            ))}
            {selectedBookId && !selected && (
              // The shown book stays in the list after its last mark went.
              <BookRow
                active
                title={selectedTitle}
                count={0}
                onSelect={() => onSelectBook(selectedBookId)}
                icon={<Cover url={selectedBook?.coverUrl} />}
              />
            )}
          </ul>
        </ScrollArea>
      </nav>
      <section aria-label={heading} className="flex min-w-0 flex-1 flex-col pt-6">
        <div className={cn("mb-3 flex min-h-8 items-center justify-between gap-2", COLUMN)}>
          <Body as="h2" className="min-w-0 truncate font-serif text-lg text-fg">
            {heading}
          </Body>
          {exportButton}
        </div>
        {browser}
      </section>
    </div>
  );
}

/** Every book's marks: a heading per book (choosing it narrows the page to that book), its marks below. */
function MarksByBook({
  books,
  shown,
  titleOf,
  onSelectBook,
  onOpenPassage,
  onDelete,
  questions,
}: {
  books: BookMarks<LibraryBook>[];
  shown: Mark[];
  titleOf: (entry: BookMarks<LibraryBook>) => string;
  onSelectBook: (bookId: string) => void;
  onOpenPassage: (bookId: string, cfi: string) => void;
  onDelete: (id: string) => void;
  questions: NotesListQuestions;
}) {
  const shownIds = new Set(shown.map((mark) => mark.id));
  return (
    <div className="pb-6">
      {books.map((entry) => {
        const marks = entry.marks.filter((mark) => shownIds.has(mark.id));
        if (marks.length === 0) return null;
        return (
          <section key={entry.bookId} aria-label={titleOf(entry)}>
            {/* Pinned while its book's marks scroll past, over the page's surface. */}
            <div className="sticky top-0 z-[1] bg-[var(--ra-main-surface-color)] px-2 pt-4">
              {/* oxlint-disable-next-line react/forbid-elements -- a book's heading that narrows the page to that book */}
              <button
                type="button"
                onClick={() => onSelectBook(entry.bookId)}
                className="flex touch-target max-w-full items-baseline gap-2 rounded-control px-2 py-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
              >
                <span className="truncate font-serif text-base text-fg hover:text-fg-muted">{titleOf(entry)}</span>
                {entry.book?.author && (
                  <span className="shrink-0 truncate font-sans text-caption text-fg-subtle">{entry.book.author}</span>
                )}
              </button>
            </div>
            <ReaderNotesList
              annotations={marks}
              tocEntries={[]}
              onNavigate={(cfi) => onOpenPassage(entry.bookId, cfi)}
              onDelete={onDelete}
              questions={questions}
              // Counted over every book: many short lists are as long as one.
              windowed={shown.length >= WINDOWED_FROM}
            />
          </section>
        );
      })}
    </div>
  );
}

function BookRow({
  active,
  title,
  count,
  onSelect,
  icon,
}: {
  active: boolean;
  title: string;
  /** Null while the count is unknown (loading or failed), not zero. */
  count: number | null;
  onSelect: () => void;
  icon: ReactNode;
}) {
  return (
    <li>
      {/* oxlint-disable-next-line react/forbid-elements -- a book in the page's book list, selectable like a thread row */}
      <button
        type="button"
        aria-current={active ? "true" : undefined}
        onClick={onSelect}
        title={title}
        className={cn(
          "flex w-full min-w-0 items-center gap-3 rounded-control px-2 py-1.5 text-left font-sans text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
          active ? "bg-fill-strong text-fg" : "text-fg-muted hover:bg-fill hover:text-fg",
        )}
      >
        <span className="flex h-8 w-6 shrink-0 items-center justify-center text-fg-subtle">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {count !== null && (
          <>
            {/* Read as "Walden, 2", not "Walden2". */}
            <span className="sr-only">, </span>
            <Count value={count} />
          </>
        )}
      </button>
    </li>
  );
}

function Cover({ url }: { url?: string | null }) {
  return url ? (
    <img src={url} alt="" loading="lazy" className="h-8 w-6 rounded-fine border border-border object-cover" />
  ) : (
    <span className="h-8 w-6 rounded-fine border border-border bg-fill" />
  );
}

function Count({ value }: { value: number }) {
  return <span className="shrink-0 font-sans text-caption tabular-nums text-fg-subtle">{formatNumber(value)}</span>;
}
