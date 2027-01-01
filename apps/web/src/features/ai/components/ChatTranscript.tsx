import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { ChatCircleDots } from "@phosphor-icons/react";
import { EmptyState, InlineError, ScrollArea, Spinner } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation, type ErrorDescription } from "@/i18n";
import { useFoundMessage } from "../hooks/useFoundMessage";
import { useReplyPacing } from "../hooks/useReplyPacing";
import { useTranscriptAutoScroll } from "../hooks/useTranscriptAutoScroll";
import type { SelectionActionInput } from "@/features/plugins";
import type { AnswerMarks } from "../hooks/useAnswerMarks";
import { useReplySelection } from "../hooks/useReplySelection";
import { chatColumnClassName } from "../lib/chat-column";
import type { ChatAssistantPart, ChatMessage, ChatQuoteAttachment, ChatSelectionAttachment } from "../lib/chat-types";
import { passageOf, quoteOf } from "../lib/message-attachments";
import { quotedRange } from "../lib/reply-selection";
import { ChatActivityStatus } from "./ChatActivityStatus";
import { ChatMessageItem } from "./ChatMessageItem";
import { ChatSetupGate } from "./ChatSetupGate";
import { ReplyMenus } from "./ReplyMenus";

type ChatTranscriptProps = {
  scope?: "book" | "global";
  messages: ChatMessage[];
  isLoading: boolean;
  /** The conversation could not be read; shown in place of the transcript. */
  loadFailure?: ErrorDescription | null;
  /** Read the conversation again; offered when `loadFailure` is retryable. */
  onRetryLoad?: () => void;
  /** The store did not take the last turn's messages: they show, marked as not saved. */
  saveFailure?: ErrorDescription | null;
  /** Save them again; offered when `saveFailure` is retryable. */
  onRetrySave?: () => void;
  isStreaming: boolean;
  streamingParts: ChatAssistantPart[];
  /** The id the reply being written will be saved under. */
  streamingId: string | null;
  status: string | null;
  /** Re-run the last turn; offered only on the transcript's last message. */
  onRetry?: () => void;
  /** Answer the last question afresh with new text; offered on it only. */
  onEdit?: (messageId: string, text: string) => boolean;
  /** What an empty conversation shows in place of the default prompt (the
   *  Agent page's welcome). */
  emptyState?: ReactNode;
  /** The reader's marks on the replies, and the commands to make them. */
  marks?: AnswerMarks;
  /** Answer to words of a reply: they go into the composer. */
  onQuote?: (quote: ChatQuoteAttachment) => void;
  /** The conversation's book, for the plugins' actions on selected words. */
  book?: SelectionActionInput["book"];
};

/** Questions that ask about the same passage as the question before them (the composer kept it). */
function continuedPassages(messages: readonly ChatMessage[]): Set<string> {
  const continued = new Set<string>();
  let previous: ChatSelectionAttachment | undefined;
  for (const message of messages) {
    if (message.role !== "user") continue;
    const passage = passageOf(message);
    if (passage && previous && passage.text === previous.text && passage.cfiRange === previous.cfiRange)
      continued.add(message.id);
    previous = passage;
  }
  return continued;
}

/**
 * The quiet activity row shown while the model is between visible outputs and
 * has no activity group to say so. The leading space is the group's caret: when
 * the first thought or call arrives, the group's header takes this row's place
 * with the spinner and label exactly where they were.
 */
function ThinkingRow({ label }: { label: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <span className="w-3 shrink-0" aria-hidden="true" />
      <ChatActivityStatus label={label} />
    </div>
  );
}

/**
 * The scrolling conversation: prior turns, the in-progress assistant turn
 * (thinking, tool steps and prose as they happen), and a "thinking" indicator
 * whenever the model is working but nothing is streaming — before the first
 * event, and in the gap after a round's tools finish. Scroll policy lives in
 * useTranscriptAutoScroll (anchored by default, opt-in follow); the pace the
 * reply's prose appears at lives in useReplyPacing.
 */
export function ChatTranscript({
  scope = "book",
  messages: conversation,
  isLoading,
  loadFailure = null,
  onRetryLoad,
  saveFailure = null,
  onRetrySave,
  isStreaming: turnStreaming,
  streamingParts: turnParts,
  streamingId: turnReplyId,
  status,
  onRetry,
  onEdit,
  emptyState,
  marks,
  onQuote,
  book,
}: ChatTranscriptProps) {
  const { t } = useTranslation(["ai", "common"]);
  // Everything below renders the paced reply: prose revealed evenly rather
  // than in the bursts it arrives in, the turn kept live until it has landed.
  const { messages, isStreaming, streamingParts, streamingId } = useReplyPacing({
    messages: conversation,
    isLoading,
    isStreaming: turnStreaming,
    streamingParts: turnParts,
    streamingId: turnReplyId,
  });
  const { containerRef, contentRef, liveTurnRef, liveTurnId, liveTurnMinHeight } = useTranscriptAutoScroll({
    messages,
    streamingParts,
    isStreaming,
    isLoading,
  });
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const attachViewport = useCallback(
    (node: HTMLDivElement | null) => {
      containerRef(node);
      setViewport(node);
    },
    [containerRef],
  );
  // After the scroll policy, which goes to the latest turns when a conversation opens.
  useFoundMessage(viewport, messages);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const { target, anchorRect, targetRange, finish, pointAt } = useReplySelection({
    viewport,
    contentRef,
    menuRef,
    revision: marks?.byMessage,
  });
  const showQuote = useCallback(
    (quote: ChatQuoteAttachment) => {
      const range = contentRef.current && quotedRange(contentRef.current, quote.messageId, quote.text);
      if (range) pointAt(range);
    },
    [contentRef, pointAt],
  );
  const shownIds = useMemo(() => new Set(messages.map((message) => message.id)), [messages]);
  const continued = useMemo(() => continuedPassages(messages), [messages]);

  if (loadFailure) {
    return (
      <div className="flex flex-1 items-center justify-center px-6 py-10">
        <InlineError
          title={t("ai:chat.loadFailed")}
          onRetry={loadFailure.retryable ? onRetryLoad : undefined}
          retryLabel={t("common:errorBoundary.retry")}
        >
          {loadFailure.body}
        </InlineError>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner size="sm" label={t("chat.loadingConversation")} />
      </div>
    );
  }

  if (messages.length === 0 && !isStreaming) {
    return (
      // In the middle while there is room, and scrolled from its top where there is not.
      <div className="flex min-h-0 flex-1 overflow-y-auto px-6 py-10">
        <div className="m-auto flex w-full justify-center">
          <ChatSetupGate size={scope === "global" ? "display" : "default"}>
            {emptyState ?? (
              <EmptyState
                icon={<ChatCircleDots size={28} weight="regular" />}
                title={t(scope === "global" ? "chat.globalEmpty.title" : "chat.empty.title")}
                description={t(scope === "global" ? "chat.globalEmpty.description" : "chat.empty.description")}
              />
            )}
          </ChatSetupGate>
        </div>
      </div>
    );
  }

  // After a round's tool calls settle, the model is composing its next step —
  // without this the transcript would sit visually dead until the next chunk.
  // A reference stack or a figure can also end a round (suppressed present_* calls leave
  // no tool row behind, only the cards).
  const lastPart = streamingParts[streamingParts.length - 1];
  const waitingForUser = lastPart?.type === "interaction" && lastPart.state === "pending";
  // Reasoning or a call puts the activity group on screen, and its header
  // carries the waiting state from then on.
  const hasActivity = streamingParts.some(
    (part) => part.type === "tool" || (part.type === "thinking" && part.text.trim().length > 0),
  );
  const hasVisibleOutput = streamingParts.some(
    (part) => part.type !== "thinking" && (part.type !== "text" || part.text.trim().length > 0),
  );
  const awaitingNextRound =
    isStreaming &&
    (lastPart?.type === "tool" ||
      lastPart?.type === "reference" ||
      lastPart?.type === "figure" ||
      (lastPart?.type === "interaction" && lastPart.state !== "pending")) &&
    !streamingParts.some((part) => part.type === "tool" && part.state === "running");

  const liveTurnIndex = liveTurnId ? messages.findIndex((message) => message.id === liveTurnId) : -1;
  const settledMessages = liveTurnIndex >= 0 ? messages.slice(0, liveTurnIndex) : messages;
  const liveMessages = liveTurnIndex >= 0 ? messages.slice(liveTurnIndex) : [];

  // Retry only ever targets the LAST message (any role — a transcript can end
  // on a user turn after an abort with no reply), and never mid-stream.
  const lastMessageId = messages[messages.length - 1]?.id;
  const retryFor = (message: ChatMessage) =>
    onRetry && !isStreaming && message.id === lastMessageId ? onRetry : undefined;
  // Edit targets the last QUESTION, whether or not a reply follows it: the
  // transcript is linear, so editing an earlier one would discard the
  // exchanges after it.
  const lastQuestionId = messages.findLast((message) => message.role === "user")?.id;
  const editFor = (message: ChatMessage) =>
    onEdit && !isStreaming && message.id === lastQuestionId ? onEdit : undefined;
  const itemFor = (message: ChatMessage) => (
    <ChatMessageItem
      key={message.id}
      message={message}
      latest={!isStreaming && message.id === lastMessageId}
      onRetry={retryFor(message)}
      onEdit={editFor(message)}
      keepable={message.id === lastQuestionId}
      marks={marks?.byMessage.get(message.id)}
      continuesPassage={continued.has(message.id)}
      // A quoted reply that was deleted has nothing to show.
      onShowQuote={shownIds.has(quoteOf(message)?.messageId ?? "") ? showQuote : undefined}
    />
  );

  // Among the messages, under the id it is saved with: the finished reply is
  // the same item, and what the reader opened in it stays open.
  const streamingItem = isStreaming && streamingParts.length > 0 && (
    <ChatMessageItem
      key={streamingId}
      message={{
        id: streamingId ?? "",
        role: "assistant",
        content: "",
        parts: streamingParts,
        createdAt: "",
      }}
      streaming
      pendingStatus={awaitingNextRound ? (status ?? t("chat.thinking")) : undefined}
    />
  );
  const thinkingRow = isStreaming && !waitingForUser && !hasActivity && (!hasVisibleOutput || awaitingNextRound) && (
    <ThinkingRow label={status ?? t("chat.thinking")} />
  );

  const notSaved = saveFailure && !isStreaming && (
    <InlineError
      title={t("ai:chat.notSaved")}
      onRetry={saveFailure.retryable ? onRetrySave : undefined}
      retryLabel={t("common:errorBoundary.retry")}
    >
      {saveFailure.body}
    </InlineError>
  );

  return (
    // The menus over selected words float over the scrolling text, in its box.
    // overflow-x-hidden: the transcript must never scroll sideways — wide
    // content (code blocks, tables) scrolls inside its own streamdown frame,
    // and edge-hugging tooltip bubbles must not widen the scroll area.
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ScrollArea
        ref={attachViewport}
        className={cn(
          "min-h-0 flex-1 overflow-x-hidden",
          // The Agent page's column is centered: the scrollbar's width on both sides keeps it in line with the plate.
          scope === "global" && "[scrollbar-gutter:stable_both-edges]",
        )}
      >
        {/* ra-chat-selectable opts back into text selection (the app chrome is
          globally non-selectable) so replies and quoted passages can be copied.
          max-w-2xl caps line length for readability on wide surfaces (the
          Context page); the ScrollArea stays full-width so the scrollbar sits
          at the surface edge. In the reader panel the cap is a no-op.
          The end of it clears the message plate, which lies over the last of
          the scroll area (see ChatComposer). */}
        <div
          ref={contentRef}
          className={cn("ra-chat-selectable flex flex-col gap-4 pt-4 pb-7", chatColumnClassName(scope))}
        >
          {marks?.loadFailure && (
            <InlineError
              compact
              onRetry={marks.loadFailure.retryable ? marks.retryLoad : undefined}
              retryLabel={t("common:errorBoundary.retry")}
            >
              {t("ai:chat.marksLoadFailed")}
            </InlineError>
          )}
          {[...settledMessages.map(itemFor), liveTurnIndex < 0 && streamingItem]}

          {liveTurnIndex >= 0 ? (
            /* The live turn: the pinned question plus the reply streaming under
             it. Its min-height (anchored mode) reserves the space the reply
             streams into, so the view never has to chase it. */
            <div
              ref={liveTurnRef}
              className="flex flex-col gap-4"
              style={liveTurnMinHeight ? { minHeight: liveTurnMinHeight } : undefined}
            >
              {[...liveMessages.map(itemFor), streamingItem]}
              {thinkingRow}
              {/* Under the reply, not under the room reserved for it, which may end out of sight. */}
              {notSaved}
            </div>
          ) : (
            <>
              {thinkingRow}
              {notSaved}
            </>
          )}
        </div>
      </ScrollArea>
      <ReplyMenus
        menuRef={menuRef}
        target={target}
        anchorRect={anchorRect}
        targetRange={targetRange}
        onDone={finish}
        marks={marks}
        onQuote={onQuote}
        book={book}
      />
    </div>
  );
}
