import { useCallback, useEffect, useMemo, useState } from "react";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation, type ErrorDescription } from "@/i18n";
import { createLogger } from "@/platform/logger";
import { conversationNoteCommands, observeConversationNotes } from "../lib/observe-conversation-notes";
import type { AnswerMarkEntry, QuestionThread } from "@/features/annotations";
import { answerMarkEntries, questionThread } from "../lib/question-threads";

const log = createLogger("question-threads");
const NO_THREADS: readonly QuestionThread[] = [];
const NO_MARKS: readonly AnswerMarkEntry[] = [];

/** Whose questions: one book's, or every library book's. */
export type QuestionThreadsScope = { kind: "book"; bookId: string } | { kind: "all" };

export type QuestionThreads = {
  /** The scope's question threads. */
  threads: readonly QuestionThread[];
  /** The reader's marks on their answers. */
  marks: readonly AnswerMarkEntry[];
  /** Until the first read lands. */
  isLoading: boolean;
  /** The questions could not be read: the lists show the rest, and say so. */
  loadFailure: ErrorDescription | null;
  retryLoad: () => void;
  /** Delete a thread: its questions and answers leave the book's conversation. */
  remove: (thread: QuestionThread) => void;
  /** Take a mark off its answer. */
  unmark: (mark: AnswerMarkEntry) => void;
};

/**
 * The questions asked about one book or every library book, as the notes
 * lists show them, followed while a list is open; none for a null scope (no
 * book yet). A failed re-read keeps the threads already shown beside its
 * error; a failed delete says so in a toast.
 */
export function useQuestionThreads(scope: QuestionThreadsScope | null): QuestionThreads {
  const { t } = useTranslation("ai");
  const { toast } = useToast();
  const bookId = scope?.kind === "book" ? scope.bookId : null;
  const observed = scope !== null;
  const key = scope ? (bookId ?? "*") : "";
  const [state, setState] = useState<{
    key: string;
    threads: readonly QuestionThread[];
    marks: readonly AnswerMarkEntry[];
    failure: unknown;
  } | null>(null);
  const [request, setRequest] = useState(0);
  const retryLoad = useCallback(() => setRequest((value) => value + 1), []);

  useEffect(() => {
    if (!observed) return;
    const lifetime = new AbortController();
    const stop = observeConversationNotes(
      bookId,
      (event) => {
        if (event.status === "failed") log.warn("Reading the books' questions failed", event.error);
        if (event.status === "ready") {
          setState({
            key,
            threads: event.notes.map(questionThread),
            marks: answerMarkEntries(event.notes, event.marks),
            failure: null,
          });
          return;
        }
        setState((current) => ({
          key,
          threads: current?.key === key ? current.threads : NO_THREADS,
          marks: current?.key === key ? current.marks : NO_MARKS,
          failure: event.error,
        }));
      },
      lifetime.signal,
    );
    return () => {
      lifetime.abort();
      stop();
    };
  }, [observed, bookId, key, request]);

  const current = state?.key === key ? state : null;
  const failure = current?.failure ?? null;
  const loadFailure = useMemo(() => (failure ? describeError(failure) : null), [failure]);
  const remove = useCallback(
    (thread: QuestionThread) => {
      conversationNoteCommands("user")
        .removeMessages(thread.bookId, thread.messageIds)
        .catch((error: unknown) => {
          log.error("Deleting a book's questions failed", error);
          toast({
            variant: "destructive",
            title: t("note.deleteThreadFailed"),
            description: describeError(error).body,
          });
        });
    },
    [t, toast],
  );

  const unmark = useCallback(
    ({ id, messageId, thread }: AnswerMarkEntry) => {
      conversationNoteCommands("user")
        .unmark({ id, messageId, conversationId: thread.bookId })
        .catch((error: unknown) => {
          log.error("Taking a mark off an answer failed", error);
          toast({ variant: "destructive", title: t("chat.unmarkFailed"), description: describeError(error).body });
        });
    },
    [t, toast],
  );

  return {
    threads: current?.threads ?? NO_THREADS,
    marks: current?.marks ?? NO_MARKS,
    isLoading: observed && !current,
    loadFailure,
    retryLoad,
    remove,
    unmark,
  };
}
