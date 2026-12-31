import type { Ref } from "react";
import { useTranslation } from "@/i18n";
import type { NotesListMark } from "@/features/annotations";
import { MarksBrowser, ReaderNotesList, type NotesListQuestions } from "@/features/reader";
import { type ChapterAnchor, type MarksFilter } from "@/features/reader/runtime";
import { BookDetailsPageHeader } from "./BookDetailsPageHeader";

export type BookMarksFilter = MarksFilter;

type BookMarksPageProps = {
  marks: NotesListMark[];
  chapters: readonly ChapterAnchor[];
  isLoading: boolean;
  loadFailed: boolean;
  loadErrorCode?: string;
  onRetry: () => void;
  filter: BookMarksFilter;
  onFilterChange: (filter: BookMarksFilter) => void;
  query: string;
  onQueryChange: (query: string) => void;
  onBack: () => void;
  /** Focus lands here on entry, so the way back is the first stop. */
  backRef?: Ref<HTMLButtonElement>;
  onOpenPassage: (cfi: string) => void;
  onDelete: (id: string) => void;
  /** How the book's question threads open and go; their read failure shows above the list. */
  questions: NotesListQuestions;
};

/**
 * The book details dialog's second page: the book's highlights and notes, and
 * the questions asked about it,
 * searchable and filterable, listed the way the reader's notes view lists them
 * (grouped by chapter, newest first within one). A row opens the book there.
 *
 * Fixed height, with only the list scrolling, so typing a search or switching
 * the filter never makes the dialog jump. The filters and search are the
 * shared `MarksBrowser`, as on the highlights & notes page.
 *
 * The dialog's frame has no padding: the list runs to its edges, so its
 * scrollbar sits at the dialog's border, while the heading and filters inset
 * themselves (the height is the 34rem page plus that inset).
 */
export function BookMarksPage({
  marks,
  chapters,
  isLoading,
  loadFailed,
  loadErrorCode,
  onRetry,
  filter,
  onFilterChange,
  query,
  onQueryChange,
  onBack,
  backRef,
  onOpenPassage,
  onDelete,
  questions,
}: BookMarksPageProps) {
  const { t } = useTranslation(["shelf", "reader"]);
  return (
    <div className="flex h-[min(calc(min(34rem,70vh)_+_3rem),var(--ra-overlay-room))] flex-col">
      <BookDetailsPageHeader title={t("details.annotations")} onBack={onBack} backRef={backRef} />
      <MarksBrowser
        className="flex-1"
        filtersClassName="mx-6"
        // The notes list insets its rows (for their hover surface) by two
        // steps; one more puts chapter names and the marks' rules on the
        // filters' left edge, six steps in from the dialog's.
        listClassName="px-2"
        marks={marks}
        isLoading={isLoading}
        loadFailed={loadFailed}
        loadErrorCode={loadErrorCode}
        onRetry={onRetry}
        partialFailure={questions.failure ? { description: questions.failure, onRetry: questions.onRetry } : null}
        filter={filter}
        onFilterChange={onFilterChange}
        query={query}
        onQueryChange={onQueryChange}
        emptyMessage={t("reader:emptyNotes")}
      >
        {(shown) => (
          <ReaderNotesList
            annotations={shown}
            tocEntries={chapters}
            onNavigate={onOpenPassage}
            onDelete={onDelete}
            // The browser says once that the questions could not be read.
            questions={{ onOpen: questions.onOpen, onDelete: questions.onDelete }}
          />
        )}
      </MarksBrowser>
    </div>
  );
}
