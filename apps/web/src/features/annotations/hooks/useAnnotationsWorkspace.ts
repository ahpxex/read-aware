import { useCallback, useEffect, useMemo, useState } from "react";
import { useAtom, useSetAtom } from "jotai";
import { useToast } from "@read-aware/ui";
import { userDomain } from "@/domain";
import { describeError, useTranslation, type ErrorDescription } from "@/i18n";
import { createLogger } from "@/platform/logger";
import { useQuestionNotes } from "@/features/ai";
import type { LibraryBook } from "@/features/library";
import { chapterAnchorsFromToc, type ChapterAnchor, type MarksFilter } from "@/features/reader";
import { isReaderMark } from "../lib/annotation-types";
import type { QuestionThread } from "../lib/question-thread";
import { groupMarksByBook, type BookMarks } from "../lib/marks-by-book";
import {
  annotationsSearchOpenAtom,
  annotationsWorkspaceBookAtom,
  annotationsWorkspaceFilterAtom,
  annotationsWorkspaceQueryAtom,
  settleAnnotationsSearchAtom,
} from "../state/annotations-workspace";
import { useAnnotations } from "./useAnnotations";

const log = createLogger("annotations");
const ALL_BOOKS = { kind: "all" } as const;

export type AnnotationsWorkspaceState = {
  /** Every marked book, most recently marked first. */
  books: BookMarks<LibraryBook>[];
  /** The book being shown, or null for every book. */
  selectedBookId: string | null;
  /** The shown book's library record, marked or not; null for every book, or when it left the library. */
  selectedBook: LibraryBook | null;
  selectBook: (bookId: string | null) => void;
  isLoading: boolean;
  loadFailed: boolean;
  loadErrorCode?: string;
  retry: () => void;
  /** The selected book's chapters, for grouping; empty for every book, or until read. */
  chapters: ChapterAnchor[];
  filter: MarksFilter;
  setFilter: (filter: MarksFilter) => void;
  query: string;
  setQuery: (query: string) => void;
  /** The search a phone's header opens shows its field; closing it clears the search. */
  searchOpen: boolean;
  closeSearch: () => void;
  openPassage: (bookId: string, cfi: string) => void;
  remove: (id: string) => void;
  /** The questions could not be read; the annotations still list. */
  questionsFailure: ErrorDescription | null;
  retryQuestions: () => void;
  openQuestion: (thread: QuestionThread) => void;
  removeQuestion: (thread: QuestionThread) => void;
};

/**
 * The highlights & notes page: every book's highlights and notes, and the
 * questions asked about each (a thread of them is a note on the book; the
 * traces old questions left are not listed), observed while the page is open,
 * with the selected book's chapter list read once it is chosen. A contents
 * read that fails only costs the chapter headings — the marks still list,
 * newest first.
 */
export function useAnnotationsWorkspace(library: LibraryBook[]): AnnotationsWorkspaceState {
  const { t } = useTranslation("reader");
  const { toast } = useToast();
  const { annotations, isLoading, loadFailed, loadErrorCode, refresh, remove } = useAnnotations({ kind: "all" });
  const questions = useQuestionNotes(ALL_BOOKS);
  const books = useMemo(
    () => groupMarksByBook([...annotations.filter(isReaderMark), ...questions.threads], library),
    [annotations, questions.threads, library],
  );
  const [selectedBookId, setSelectedBookId] = useAtom(annotationsWorkspaceBookAtom);
  const [filter, setFilter] = useAtom(annotationsWorkspaceFilterAtom);
  const [query, setQuery] = useAtom(annotationsWorkspaceQueryAtom);
  const [searchOpen, setSearchOpen] = useAtom(annotationsSearchOpenAtom);
  const settleSearch = useSetAtom(settleAnnotationsSearchAtom);
  useEffect(() => () => settleSearch(), [settleSearch]);

  const [chapters, setChapters] = useState<{ bookId: string; anchors: ChapterAnchor[] } | null>(null);
  const knowsChapters = chapters?.bookId === selectedBookId;
  // The same contents read a book's details dialog makes for its marks page.
  useEffect(() => {
    if (!selectedBookId || knowsChapters) return;
    const controller = new AbortController();
    userDomain.library.queries.books.getNavigationToc(selectedBookId, controller.signal).then(
      (toc) => {
        if (!controller.signal.aborted)
          setChapters({ bookId: selectedBookId, anchors: chapterAnchorsFromToc(toc.entries) });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) log.warn("reading the contents for a book's marks failed", error);
      },
    );
    return () => controller.abort();
  }, [selectedBookId, knowsChapters]);

  const openPassage = useCallback(
    (bookId: string, cfi: string) => {
      // The reader's own open path: it lands on the passage, not the last reading position.
      userDomain.reading.commands.goTo({ bookId, cfi }).catch((error: unknown) => {
        log.error("opening a book at a mark failed", error);
        toast({ variant: "destructive", title: t("marks.openFailed"), description: describeError(error).body });
      });
    },
    [t, toast],
  );

  const removeMark = useCallback(
    (id: string) => {
      remove(id).catch((error: unknown) => {
        log.error("deleting a mark from the highlights & notes page failed", error);
        toast({ variant: "destructive", title: t("annotations.deleteFailed"), description: describeError(error).body });
      });
    },
    [remove, t, toast],
  );

  // A book whose last mark was deleted is no longer among the marked books, but still in the library.
  const selectedBook = useMemo(
    () => (selectedBookId ? (library.find((book) => book.id === selectedBookId) ?? null) : null),
    [library, selectedBookId],
  );

  return {
    books,
    selectedBookId,
    selectedBook,
    selectBook: setSelectedBookId,
    isLoading: isLoading || questions.isLoading,
    loadFailed,
    loadErrorCode,
    retry: refresh,
    chapters: selectedBookId && knowsChapters ? chapters.anchors : [],
    filter,
    setFilter,
    query,
    setQuery,
    searchOpen,
    closeSearch: () => setSearchOpen(false),
    openPassage,
    remove: removeMark,
    questionsFailure: questions.loadFailure,
    retryQuestions: questions.retryLoad,
    openQuestion: questions.open,
    removeQuestion: questions.remove,
  };
}
