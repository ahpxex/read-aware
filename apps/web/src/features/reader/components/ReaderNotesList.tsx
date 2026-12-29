import type { ReactNode } from "react";
import { Body, InlineError, Spinner, VirtualRows } from "@read-aware/ui";
import { useTranslation, type ErrorDescription } from "@/i18n";
import { describeError, describeErrorCode } from "@/i18n/describe-error";
import {
  AnnotationRow,
  AnswerMarkRow,
  isReaderMark,
  QuestionThreadRow,
  type Annotation,
  type AnswerMarkEntry,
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
  /** The reader's marks on their answers, listed as marks of their own. */
  marks?: readonly AnswerMarkEntry[];
  onOpenMark?: (mark: AnswerMarkEntry) => void;
  onDeleteMark?: (mark: AnswerMarkEntry) => void;
};

/** From this many marks on, only those near the viewport are mounted: a page of thousands took a second to show. */
export const WINDOWED_FROM = 100;
/** About what a mark of two or three lines takes, with the space under it. */
const ROW_SIZE = 96;

/** A group's marks, all of them or those near the viewport. */
function MarkRows({ rows, windowed }: { rows: { key: string; content: ReactNode }[]; windowed: boolean }) {
  // The space between rows is part of each, as the window places them by their own height.
  const spaced = rows.map(({ key, content }) => ({
    key,
    size: ROW_SIZE,
    content: (
      <div key={key} className="pb-1">
        {content}
      </div>
    ),
  }));
  return windowed ? <VirtualRows rows={spaced} /> : <div>{spaced.map(({ content }) => content)}</div>;
}

/**
 * The notes view of the reader's side panel: the book's bookmarks,
 * highlights, notes, the questions asked about it and the marks on their
 * answers in one list, grouped by chapter in reading order and newest first within a chapter. The host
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
  windowed,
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
  /** Mount only the marks near the viewport; by default when there are many. For a host that shows several lists. */
  windowed?: boolean;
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
    ...(questions?.marks ?? []).map((mark) => ({ kind: "answer-mark" as const, mark })),
  ];
  const questionsFailure = questions?.failure;
  const groups = groupMarksByChapter(marks, tocEntries);
  const rowOf = (mark: Mark): { key: string; content: ReactNode } => {
    switch (mark.kind) {
      case "bookmark":
        return {
          key: `b:${mark.bookmark.id}`,
          content: (
            <BookmarkRow
              bookmark={mark.bookmark}
              onOpen={bookmarks!.onOpen}
              onRename={bookmarks!.onRename}
              onRemove={bookmarks!.onRemove}
            />
          ),
        };
      case "question":
        return {
          key: mark.thread.id,
          content: <QuestionThreadRow thread={mark.thread} onOpen={questions!.onOpen} onDelete={questions!.onDelete} />,
        };
      case "answer-mark":
        return {
          key: `m:${mark.mark.id}`,
          content: (
            <AnswerMarkRow
              mark={mark.mark}
              onOpen={(entry) => questions?.onOpenMark?.(entry)}
              onDelete={(entry) => questions?.onDeleteMark?.(entry)}
            />
          ),
        };
      case "annotation":
        return {
          key: mark.annotation.id,
          content: <AnnotationRow annotation={mark.annotation} onNavigate={onNavigate} onDelete={onDelete} />,
        };
    }
  };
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
        <Body size="sm" className="px-2 py-4 text-fg-muted">
          {t("emptyNotes")}
        </Body>
      ) : (
        groups.map((group, index) => (
          <div key={group.label ?? `__rest__${index}`}>
            {/* Pinned while its chapter's marks scroll past, over the panel's surface. */}
            {group.label && (
              <p className="sticky top-0 z-[1] bg-[var(--ra-panel-surface,var(--ra-main-surface-color))] px-2 py-1.5 font-sans text-caption font-medium text-fg-subtle">
                {group.label}
              </p>
            )}
            <MarkRows windowed={windowed ?? marks.length >= WINDOWED_FROM} rows={group.items.map(rowOf)} />
          </div>
        ))
      )}
    </div>
  );
}
