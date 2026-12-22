import { useCallback, useMemo } from "react";
import { useToast } from "@read-aware/ui";
import {
  conversationNoteCommands,
  noteMessageIds,
  passageNoteKey,
  type AnswerMark,
  type ConversationExchange,
} from "@/features/ai";
import { describeError, useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";
import type { ReaderConversationNotes } from "../lib/observe-reader-annotations";

const log = createLogger("reader-questions");

export type PassageQuestions = {
  /** The questions asked about the passage, oldest first. */
  exchanges: readonly ConversationExchange[];
  /** The reader's marks on their answers, by message. */
  marks: ReadonlyMap<string, readonly AnswerMark[]>;
  /** Delete a question and its answer from the book's conversation. */
  remove: (exchange: ConversationExchange) => void;
};

const NONE: readonly ConversationExchange[] = [];

/**
 * The questions the reader asked about one passage (`cfiRange`) of the open
 * book, read from the book's conversation notes, and their deletion. Deleting
 * one deletes it from the conversation: the chat and the card never disagree.
 */
export function usePassageQuestions(
  bookId: string | undefined,
  questions: ReaderConversationNotes,
  cfiRange: string | null,
): PassageQuestions {
  const { t } = useTranslation("ai");
  const { toast } = useToast();
  const exchanges = useMemo(() => {
    if (!cfiRange) return NONE;
    return questions.notes.find((note) => note.key === passageNoteKey(cfiRange))?.exchanges ?? NONE;
  }, [questions.notes, cfiRange]);
  const marks = useMemo(() => {
    const byMessage = new Map<string, AnswerMark[]>();
    for (const mark of questions.marks) {
      const list = byMessage.get(mark.messageId);
      if (list) list.push(mark);
      else byMessage.set(mark.messageId, [mark]);
    }
    return byMessage;
  }, [questions.marks]);
  const remove = useCallback(
    (exchange: ConversationExchange) => {
      if (!bookId) return;
      conversationNoteCommands("user")
        .removeMessages(bookId, noteMessageIds([exchange]))
        .catch((error: unknown) => {
          log.error("Could not delete a question from the book's conversation", error);
          toast({
            variant: "destructive",
            title: t("note.deleteExchangeFailed"),
            description: describeError(error).body,
          });
        });
    },
    [bookId, t, toast],
  );
  return { exchanges, marks, remove };
}
