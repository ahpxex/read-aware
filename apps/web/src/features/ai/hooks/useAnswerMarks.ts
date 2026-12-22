import { useCallback, useEffect, useMemo, useState } from "react";
import { useToast } from "@read-aware/ui";
import { conversationNoteCommands, observeAnswerMarks, type AnswerMark } from "../lib/observe-conversation-notes";
import { getDefaultMarkColor } from "@/features/annotations";
import { describeError, useTranslation, type ErrorDescription } from "@/i18n";
import { createLogger } from "@/platform/logger";
import type { AnswerSelection } from "../lib/answer-mark-selection";

const log = createLogger("answer-marks");
const NO_MARKS: readonly AnswerMark[] = [];

export type AnswerMarks = {
  /** The conversation's marks, by message. */
  byMessage: ReadonlyMap<string, readonly AnswerMark[]>;
  /** The marks could not be read: the replies show without them, and say so. */
  loadFailure: ErrorDescription | null;
  retryLoad: () => void;
  mark: (selection: AnswerSelection) => void;
  unmark: (target: { markId: string; messageId: string }) => void;
};

/**
 * The reader's marks on one conversation's replies, followed while it is
 * shown, and the commands to add and remove them. A failed write says so in
 * a toast; the marks on screen are always the store's.
 */
export function useAnswerMarks(conversationId: string): AnswerMarks {
  const { t } = useTranslation("ai");
  const { toast } = useToast();
  const [state, setState] = useState<{ id: string; marks: readonly AnswerMark[]; failure: unknown } | null>(null);
  const [request, setRequest] = useState(0);
  const retryLoad = useCallback(() => setRequest((value) => value + 1), []);

  useEffect(() => {
    const lifetime = new AbortController();
    const stop = observeAnswerMarks(
      conversationId,
      (event) => {
        if (event.status === "failed") log.warn("Reading the marks on replies failed", event.error);
        setState((current) => ({
          id: conversationId,
          // A failed re-read keeps the marks already shown beside its error.
          marks: event.status === "ready" ? event.marks : current?.id === conversationId ? current.marks : NO_MARKS,
          failure: event.status === "failed" ? event.error : null,
        }));
      },
      lifetime.signal,
    );
    return () => {
      lifetime.abort();
      stop();
    };
  }, [conversationId, request]);

  const marks = state?.id === conversationId ? state.marks : NO_MARKS;
  const byMessage = useMemo(() => {
    const grouped = new Map<string, AnswerMark[]>();
    for (const item of marks) {
      const list = grouped.get(item.messageId);
      if (list) list.push(item);
      else grouped.set(item.messageId, [item]);
    }
    return grouped;
  }, [marks]);
  const failure = state?.id === conversationId ? state.failure : null;
  const loadFailure = useMemo(() => (failure ? describeError(failure) : null), [failure]);

  const fail = useCallback(
    (title: string, error: unknown) => {
      log.error(title, error);
      toast({ variant: "destructive", title, description: describeError(error).body });
    },
    [toast],
  );
  const mark = useCallback(
    (selection: AnswerSelection) => {
      conversationNoteCommands("user")
        .mark({ conversationId, messageId: selection.messageId, color: getDefaultMarkColor(), ...selection.anchor })
        .catch((error: unknown) => fail(t("chat.markFailed"), error));
    },
    [conversationId, fail, t],
  );
  const unmark = useCallback(
    (target: { markId: string; messageId: string }) => {
      conversationNoteCommands("user")
        .unmark({ id: target.markId, conversationId, messageId: target.messageId })
        .catch((error: unknown) => fail(t("chat.unmarkFailed"), error));
    },
    [conversationId, fail, t],
  );

  return { byMessage, loadFailure, retryLoad, mark, unmark };
}
