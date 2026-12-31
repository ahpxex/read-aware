import { useCallback, useEffect, useMemo, useState } from "react";
import { useToast } from "@read-aware/ui";
import { conversationNoteCommands, observeAnswerMarks, type AnswerMark } from "../lib/observe-conversation-notes";
import type { HighlightColor, HighlightStyle } from "@read-aware/core";
import { getDefaultMarkColor, setDefaultMarkColor } from "@/features/annotations";
import { useUndoNotice } from "@/hooks/useUndoNotice";
import { describeError, useTranslation, type ErrorDescription } from "@/i18n";
import { createLogger } from "@/platform/logger";
import { compactText, type AnswerSelection } from "../lib/answer-mark-anchor";

const log = createLogger("answer-marks");
const NO_MARKS: readonly AnswerMark[] = [];

export type AnswerMarks = {
  /** The conversation's marks, by message. */
  byMessage: ReadonlyMap<string, readonly AnswerMark[]>;
  /** The marks could not be read: the replies show without them, and say so. */
  loadFailure: ErrorDescription | null;
  retryLoad: () => void;
  /** Mark words in the remembered color. Words marked already take the style instead of a second mark. */
  mark: (selection: AnswerSelection, style: HighlightStyle) => void;
  /** Recolor a mark; new marks, here and in books, take the color from then on. */
  recolor: (mark: AnswerMark, color: HighlightColor) => void;
  unmark: (mark: AnswerMark) => void;
};

/**
 * The reader's marks on one conversation's replies, followed while it is
 * shown (none for a null conversation), and the commands to add, change and remove them. A failed write says so in
 * a toast; the marks on screen are always the store's.
 */
export function useAnswerMarks(conversationId: string | null): AnswerMarks {
  const { t } = useTranslation(["ai", "common"]);
  const { toast } = useToast();
  const offerUndo = useUndoNotice();
  const [state, setState] = useState<{ id: string; marks: readonly AnswerMark[]; failure: unknown } | null>(null);
  const [request, setRequest] = useState(0);
  const retryLoad = useCallback(() => setRequest((value) => value + 1), []);

  useEffect(() => {
    if (conversationId === null) return;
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
    ({ messageId, anchor }: AnswerSelection, style: HighlightStyle) => {
      if (conversationId === null) return;
      const commands = conversationNoteCommands("user");
      const words = compactText(anchor.quote);
      const marked = byMessage
        .get(messageId)
        ?.find((item) => item.start === anchor.start && compactText(item.quote) === words);
      if (marked?.style === style) return;
      const write = marked
        ? commands.changeMark({ ...marked, style })
        : commands.mark({ conversationId, messageId, color: getDefaultMarkColor(), style, ...anchor });
      write.catch((error: unknown) => fail(t("chat.markFailed"), error));
    },
    [byMessage, conversationId, fail, t],
  );
  const recolor = useCallback(
    (marked: AnswerMark, color: HighlightColor) => {
      setDefaultMarkColor(color)
        .then(() => conversationNoteCommands("user").changeMark({ ...marked, color }))
        .catch((error: unknown) => fail(t("chat.markFailed"), error));
    },
    [fail, t],
  );
  const unmark = useCallback(
    (marked: AnswerMark) => {
      const commands = conversationNoteCommands("user");
      commands.unmark(marked).then(
        () =>
          offerUndo({
            title: t("common:undo.mark"),
            quote: marked.quote,
            place: `${marked.messageId} ${marked.start} ${marked.quote}`,
            undo: () => commands.restoreMark(marked),
          }),
        (error: unknown) => fail(t("chat.unmarkFailed"), error),
      );
    },
    [fail, offerUndo, t],
  );

  return { byMessage, loadFailure, retryLoad, mark, recolor, unmark };
}
