import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MagnifyingGlass } from "@phosphor-icons/react";
import { Body, ChoiceGroup, IconButton, InlineError, ScrollArea, SearchField, Spinner } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { describeErrorCode, formatNumber, useTranslation, type ErrorDescription } from "@/i18n";
import type { NotesListMark as Mark } from "@/features/annotations";
import { matchNotesListMarks } from "../lib/contents-search";

/** "note" takes the questions asked about a book too: each is a note on it. */
export type MarksFilter = "all" | "highlight" | "note";

type MarksBrowserProps<TMark extends Mark> = {
  /** Every mark in scope; the counts and the empty state read these. */
  marks: readonly TMark[];
  isLoading: boolean;
  /** The read failed: an error, never "nothing here". */
  loadFailed: boolean;
  loadErrorCode?: string;
  onRetry: () => void;
  /**
   * Some of the marks could not be read (the questions asked, beside the
   * annotations): the list says so above what it does show, and has no
   * "nothing here" for marks it could not read.
   */
  partialFailure?: { description: ErrorDescription; onRetry?: () => void } | null;
  filter: MarksFilter;
  onFilterChange: (filter: MarksFilter) => void;
  query: string;
  onQueryChange: (query: string) => void;
  /** What to say when there are no marks at all. */
  emptyMessage: string;
  /** Lays out the marks the filter and search leave (never called with none). */
  children: (shown: TMark[]) => ReactNode;
  className?: string;
  /** Whether the filters and search show here; false for a host that has them elsewhere (a phone's header). */
  controls?: boolean;
  /**
   * The filter row's own class, for a host whose list runs to an edge the
   * filters stay inset from (a dialog whose scrollbar sits at its border).
   */
  filtersClassName?: string;
  /** The scrolling list's own class, for the host to line rows up with the filters. */
  listClassName?: string;
  /**
   * A column inside the scrolling list, for a host that centres its content on
   * a wide page while the list scrolls the full width (its scrollbar at the
   * page's edge, not the column's).
   */
  listContentClassName?: string;
};

/**
 * Highlights and notes, the questions asked among the notes, filtered by kind and searched with the reader's own
 * matcher: the filters on one row, with search behind an icon at its end that
 * opens a quiet field in place (closing it, or Escape, clears the query); the
 * list scrolls below. The host decides how the remaining marks are laid out —
 * by chapter for one book, by book across the library.
 */
export function MarksBrowser<TMark extends Mark>({
  marks,
  isLoading,
  loadFailed,
  loadErrorCode,
  onRetry,
  partialFailure,
  filter,
  onFilterChange,
  query,
  onQueryChange,
  emptyMessage,
  children,
  className,
  controls = true,
  filtersClassName,
  listClassName,
  listContentClassName,
}: MarksBrowserProps<TMark>) {
  const { t } = useTranslation(["reader", "common"]);
  const highlightCount = marks.filter((mark) => mark.type === "highlight").length;
  const noteCount = marks.length - highlightCount;
  const trimmed = query.trim();
  const shown = useMemo(() => {
    const ofKind =
      filter === "all"
        ? [...marks]
        : marks.filter((mark) => (filter === "note" ? mark.type !== "highlight" : mark.type === filter));
    return trimmed ? matchNotesListMarks(ofKind, trimmed) : ofKind;
  }, [marks, filter, trimmed]);
  const failure = describeErrorCode(loadErrorCode ?? "annotations/observation-failed");

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      {controls && (
        <MarksControls
          className={filtersClassName}
          countsKnown={!isLoading && !loadFailed}
          {...{ highlightCount, noteCount, filter, onFilterChange, query, onQueryChange }}
        />
      )}
      <ScrollArea className={cn("min-h-0 flex-1", listClassName)}>
        <div className={listContentClassName}>
          {partialFailure && !isLoading && !loadFailed && (
            <div className="px-4 py-3">
              <InlineError
                compact
                onRetry={partialFailure.description.retryable ? partialFailure.onRetry : undefined}
                retryLabel={t("common:errorBoundary.retry")}
              >
                {partialFailure.description.body}
              </InlineError>
            </div>
          )}
          {isLoading ? (
            <div className="flex justify-center py-8">
              <Spinner size="sm" />
            </div>
          ) : loadFailed ? (
            <div className="px-4 py-4">
              <InlineError
                onRetry={failure?.retryable ? onRetry : undefined}
                retryLabel={t("common:errorBoundary.retry")}
              >
                {failure?.body ?? t("common:errors.generic")}
              </InlineError>
            </div>
          ) : marks.length === 0 ? (
            partialFailure ? null : (
              <Body className="px-4 py-4 text-sm text-fg-muted">{emptyMessage}</Body>
            )
          ) : shown.length === 0 ? (
            <Body className="px-4 py-4 text-sm text-fg-muted">
              {trimmed ? t("marks.noMatches", { query: trimmed }) : t("marks.nothingToShow")}
            </Body>
          ) : (
            children(shown)
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

type MarksControlsProps = Pick<
  MarksBrowserProps<Mark>,
  "filter" | "onFilterChange" | "query" | "onQueryChange" | "className"
> & {
  highlightCount: number;
  noteCount: number;
  /** False while loading or after a failure: the counts are unknown, not zero. */
  countsKnown: boolean;
};

function MarksControls({
  highlightCount,
  noteCount,
  countsKnown,
  filter,
  onFilterChange,
  query,
  onQueryChange,
  className,
}: MarksControlsProps) {
  const { t } = useTranslation("reader");
  const [searching, setSearching] = useState(query !== "");
  const fieldRef = useRef<HTMLInputElement | null>(null);
  const searchButtonRef = useRef<HTMLButtonElement | null>(null);
  /** Set when search closes, so focus returns to the icon that opened it. */
  const refocusSearchButton = useRef(false);
  useEffect(() => {
    if (searching) fieldRef.current?.focus();
    else if (refocusSearchButton.current) {
      refocusSearchButton.current = false;
      searchButtonRef.current?.focus();
    }
  }, [searching]);
  const closeSearch = () => {
    onQueryChange("");
    refocusSearchButton.current = true;
    setSearching(false);
  };

  const count = (value: number) => (countsKnown ? ` ${formatNumber(value)}` : "");

  return (
    <div className={cn("flex min-h-8 items-center gap-3 border-b border-border pb-1", className)}>
      <ChoiceGroup
        ariaLabel={t("marks.filter")}
        className="shrink-0"
        value={filter}
        onChange={onFilterChange}
        options={[
          { value: "all", label: t("marks.all") },
          { value: "highlight", label: `${t("marks.highlights")}${count(highlightCount)}` },
          { value: "note", label: `${t("marks.notes")}${count(noteCount)}` },
        ]}
      />
      {searching ? (
        <SearchField
          ref={fieldRef}
          size="sm"
          variant="plain"
          className="ml-auto min-w-0 flex-1"
          label={t("marks.search")}
          placeholder={t("marks.search")}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onDismiss={closeSearch}
          dismissLabel={t("marks.closeSearch")}
        />
      ) : (
        <IconButton
          ref={searchButtonRef}
          size="sm"
          className="ml-auto"
          label={t("marks.search")}
          onClick={() => setSearching(true)}
          icon={<MagnifyingGlass size={16} aria-hidden="true" />}
        />
      )}
    </div>
  );
}
