import { useCallback, useMemo } from "react";
import { useToast } from "@read-aware/ui";
import { useUndoNotice } from "@/hooks/useUndoNotice";
import { describeError, useTranslation, type ErrorDescription } from "@/i18n";
import { createLogger } from "@/platform/logger";
import { useBookChat } from "../components/BookChatProvider";
import type { ChatAssistantPart, ChatAttachment } from "../lib/chat-types";
import { conversationNotes, noteMessageIds, type ConversationExchange } from "../lib/conversation-notes";
import { passageOf } from "../lib/message-attachments";
import { conversationNoteCommands } from "../lib/observe-conversation-notes";
import type { AnswerMarks } from "./useAnswerMarks";
import type { QuestionChapter } from "./useBookConversation";
import { useReplyPacing } from "./useReplyPacing";

const log = createLogger("place-chat");
const NO_EXCHANGES: readonly PlaceExchange[] = [];
const NOTHING = { messages: [], isLoading: true, isStreaming: false, streamingParts: [], streamingId: null };

/** The reply being written to a question: what there is of it, and what the model is doing. */
export type LiveAnswer = { id: string; parts: readonly ChatAssistantPart[]; status: string | null };

export type PlaceExchange = ConversationExchange & {
  /** Its reply, while it is being written. */
  live?: LiveAnswer;
  /** Answer it again: only the conversation's last question can be. */
  retry?: () => void;
};

/** What was said at one place of the open book, and saying more there. */
export type PlaceChat = {
  exchanges: readonly PlaceExchange[];
  marks: AnswerMarks;
  /** A question asked here is being answered. */
  answering: boolean;
  /** A question asked elsewhere in the book is being answered: this place waits for it. */
  answeringElsewhere: boolean;
  /** The conversation is being read: what was said here is not known yet. */
  isLoading: boolean;
  /** The conversation could not be read: this place's part of it is not known. */
  loadFailure: ErrorDescription | null;
  retryLoad: () => void;
  /** The last thing said here did not reach the store. */
  saveFailure: ErrorDescription | null;
  retrySave: () => void;
  /** Say more here; false when the conversation did not take it. */
  send: (text: string, attachments?: readonly ChatAttachment[]) => boolean;
  stop: () => void;
  /** Delete a question and its answer from the book's conversation. */
  remove: (exchange: ConversationExchange) => void;
};

/**
 * The part of the open book's conversation asked at one place (`placeKey`): a
 * passage's, for its note card, or a chapter's. It is the conversation the
 * chat panel shows, live reply and all, so what is said here is there too.
 * What is sent goes on with this place: the passage goes with it, or the
 * chapter whose questions these are. Null with no book's chat at hand.
 */
export function usePlaceChat(key: string | null): PlaceChat | null {
  const { t } = useTranslation(["ai", "common"]);
  const { toast } = useToast();
  const offerUndo = useUndoNotice();
  const chat = useBookChat();
  const conversation = chat?.conversation;
  const { messages, isStreaming, streamingParts, streamingId } = useReplyPacing(conversation ?? NOTHING);
  const bookId = chat?.book.id ?? "";
  const note = useMemo(
    () => (key ? conversationNotes(bookId, messages).find((item) => item.key === key) : undefined),
    [bookId, key, messages],
  );
  const asked = note?.exchanges.at(-1)?.question.id;
  const isLast = asked !== undefined && asked === messages.findLast((message) => message.role === "user")?.id;
  const answering = isStreaming && isLast;

  const remove = useCallback(
    (exchange: ConversationExchange) => {
      const commands = conversationNoteCommands("user");
      commands.removeMessages(bookId, noteMessageIds([exchange])).then(
        ({ deleted }) =>
          offerUndo({
            title: t("common:undo.question"),
            quote: exchange.question.content,
            undo: () => commands.restoreMessages(deleted),
          }),
        (error: unknown) => {
          log.error("Could not delete a question from the book's conversation", error);
          toast({
            variant: "destructive",
            title: t("note.deleteExchangeFailed"),
            description: describeError(error).body,
          });
        },
      );
    },
    [bookId, offerUndo, t, toast],
  );

  const status = conversation?.status ?? null;
  const retry = conversation?.retry;
  // Settled exchanges keep their identity while another one is answered.
  const exchanges = useMemo((): readonly PlaceExchange[] => {
    if (!note) return NO_EXCHANGES;
    if (!isLast) return note.exchanges;
    return [
      ...note.exchanges.slice(0, -1),
      {
        ...note.exchanges.at(-1)!,
        ...(isStreaming
          ? { live: { id: streamingId ?? "", parts: streamingParts, status } }
          : { retry: () => void retry?.() }),
      },
    ];
  }, [note, isLast, isStreaming, streamingParts, streamingId, status, retry]);

  if (!chat || !conversation) return null;
  const place = note?.place;
  const passage = note && passageOf(note.exchanges[0]!.question);
  return {
    exchanges,
    marks: chat.marks,
    answering,
    answeringElsewhere: (conversation.isStreaming || isStreaming) && !isLast,
    isLoading: conversation.isLoading,
    loadFailure: conversation.loadFailure,
    retryLoad: conversation.retryLoad,
    saveFailure: isLast && !isStreaming ? conversation.saveFailure : null,
    retrySave: conversation.retrySave,
    send: (text, attachments = []) => {
      const onPassage = place?.kind === "passage" && passage && !attachments.some((item) => item.kind === "selection");
      const chapter: QuestionChapter | undefined =
        place && place.kind !== "passage"
          ? { chapterHref: place.kind === "chapter" ? place.chapterHref : null }
          : undefined;
      return conversation.send(text, [...(onPassage ? [passage] : []), ...attachments], chapter);
    },
    stop: conversation.stop,
    remove,
  };
}
