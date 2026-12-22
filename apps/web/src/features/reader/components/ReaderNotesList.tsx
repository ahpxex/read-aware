import { Body, InlineError, Spinner } from "@read-aware/ui";
import { useTranslation, type ErrorDescription } from "@/i18n";
import { describeError, describeErrorCode } from "@/i18n/describe-error";
import {
  AnnotationRow,
  isReaderMark,
  QuestionThreadRow,
  type Annotation,
  type QuestionThread,
} from "@/features/annotations";
import { groupMarksByChapter, type ChapterAnchor, type Mark } from "../lib/notes-grouping";
import { BookmarkRow, type ReaderBookmarks } from "./ReaderBookmarkList";

/** The questions asked about the book, listed among its notes: how they open and go. */
export type NotesListQuestions = {
  /** Their read failed: the list says so beside the rest. */
  failure?: ErrorDescription | null;
  onRetry?: () => void;
  onOpen: (thread: QuestionThread) => void;
  onDelete: (thread: QuestionThread) => void;
};

/**
 * The notes view of the reader's side panel: the book's bookmarks,
 * highlights, notes and the questions asked about it in one list, grouped by
 * chapter in reading order and newest first within a chapter. The host
 * scrolls.
 */
export function ReaderNotesList({
  annotations,
  loadFailed = false,
  loadErrorCode,
  isLoading = false,
  onRetryLoad,
  tocEntries,
  onNavigate,
  onDelete,
  bookmarks,
  questions,
}: {
  /** The book's annotations and, when `questions` says how they open, its question threads. */
  annotations: readonly (Annotation | QuestionThread)[];
  /** The read failed — render an error state, never "no annotations yet". */
  loadFailed?: boolean;
  loadErrorCode?: string;
  isLoading?: boolean;
  onRetryLoad?: () => void;
  tocEntries: readonly ChapterAnchor[];
  onNavigate: (cfiRange: string) => void;
  onDelete: (id: string) => void;
  /** The book's bookmarks, listed among the annotations. */
  bookmarks?: ReaderBookmarks;
  questions?: NotesListQuestions;
}) {
  const { t } = useTranslation(["reader", "common"]);
  const marks: Mark[] = [
    ...(bookmarks?.bookmarks ?? []).map((bookmark) => ({ kind: "bookmark" as const, bookmark })),
    ...(loadFailed || isLoading ? [] : annotations).flatMap((entry): Mark[] =>
      entry.type === "question"
        ? questions
          ? [{ kind: "question", thread: entry }]
          : []
        : // Questions are their threads now, not the traces they once left.
          isReaderMark(entry)
          ? [{ kind: "annotation", annotation: entry }]
          : [],
    ),
  ];
  const questionsFailure = questions?.failure;
  const groups = groupMarksByChapter(marks, tocEntries);
  const failure = describeErrorCode(loadErrorCode);
  const bookmarksFailure = bookmarks?.failed
    ? describeError(bookmarks.error, { fallback: t("bookmarksLoadFailed") })
    : null;

  return (
    // A narrow inset: rows carry their own padding and hover surface.
    <div data-swipe-reveal-scope className="flex flex-col gap-3 px-2 py-3">
      {loadFailed && (
        <div className="px-1 py-3">
          <InlineError
            onRetry={failure?.retryable ? onRetryLoad : undefined}
            retryLabel={t("common:errorBoundary.retry")}
          >
            {failure?.body ?? t("common:errors.generic")}
          </InlineError>
        </div>
      )}
      {bookmarksFailure && (
        <div className="px-1 py-3">
          <InlineError
            compact
            onRetry={bookmarksFailure.retryable ? bookmarks?.onRetry : undefined}
            retryLabel={t("common:errorBoundary.retry")}
          >
            {bookmarksFailure.body}
          </InlineError>
        </div>
      )}
      {questionsFailure && (
        <div className="px-1 py-3">
          <InlineError
            compact
            onRetry={questionsFailure.retryable ? questions?.onRetry : undefined}
            retryLabel={t("common:errorBoundary.retry")}
          >
            {questionsFailure.body}
          </InlineError>
        </div>
      )}
      {isLoading ? (
        <div className="flex justify-center py-6">
          <Spinner size="sm" />
        </div>
      ) : marks.length === 0 && !loadFailed && !bookmarks?.failed && !questionsFailure ? (
        <Body className="px-2 py-4 text-sm text-fg-muted">{t("emptyNotes")}</Body>
      ) : (
        groups.map((group, index) => (
          <div key={group.label ?? `__rest__${index}`}>
            {/* Pinned while its chapter's marks scroll past, over the panel's surface. */}
            {group.label && (
              <p className="sticky top-0 z-[1] bg-[var(--ra-panel-surface,var(--ra-main-surface-color))] px-2 py-1.5 font-sans text-xs font-medium text-fg-subtle">
                {group.label}
              </p>
            )}
            <div className="flex flex-col gap-1">
              {group.items.map((mark) =>
                mark.kind === "bookmark" ? (
                  <BookmarkRow
                    key={`b:${mark.bookmark.id}`}
                    bookmark={mark.bookmark}
                    onOpen={bookmarks!.onOpen}
                    onRename={bookmarks!.onRename}
                    onRemove={bookmarks!.onRemove}
                  />
                ) : mark.kind === "question" ? (
                  <QuestionThreadRow
                    key={mark.thread.id}
                    thread={mark.thread}
                    onOpen={questions!.onOpen}
                    onDelete={questions!.onDelete}
                  />
                ) : (
                  <AnnotationRow
                    key={mark.annotation.id}
                    annotation={mark.annotation}
                    onNavigate={onNavigate}
                    onDelete={onDelete}
                  />
                ),
              )}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
