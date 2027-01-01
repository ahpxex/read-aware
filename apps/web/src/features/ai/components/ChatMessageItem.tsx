import { memo, useState } from "react";
import type { ChatAssistantPart, ChatMessage, ChatQuoteAttachment } from "../lib/chat-types";
import type { AnswerMark } from "../lib/conversation-store";
import { ANSWER_MESSAGE_ATTR, CHAT_MESSAGE_ATTR, CHAT_WORDS_ATTR } from "../lib/reply-selection";
import { groupChatActivity } from "../lib/chat-activity";
import { AttachmentChip } from "./AttachmentChip";
import { ChatImageAttachment } from "./ChatImageAttachment";
import { ChatActivity } from "./ChatActivity";
import { ChatMessageActions, ChatMessageError } from "./ChatMessageActions";
import { ChatMessageEditor } from "./ChatMessageEditor";
import { ChatInteractionPrompt } from "./ChatInteractionPrompt";
import { KeepQuestion } from "./KeepQuestion";
import { Markdown } from "./Markdown";
import { ReplyFigure } from "./figures/ReplyFigure";
import { ReferenceStack } from "./references/ReferenceStack";

/**
 * One turn in the conversation. User turns sit right-aligned in a quiet chip
 * (with any attached passages above); assistant turns read as a left-aligned
 * timeline — one activity disclosure for tools and reasoning, with reference
 * stacks, figures and Markdown prose kept in their original order outside it.
 *
 * Every settled message has an action row: copy; edit when `onEdit` is passed
 * (the transcript passes it on the last question only); regenerate when
 * `onRetry` is passed (the last message only). The `latest` message keeps its
 * row on screen; earlier rows appear on hover. A failed turn shows an
 * always-visible error row instead of regenerate, with its retry inline.
 *
 * Words of either side say that they are, so selecting them offers what can be
 * done with words; a saved reply also says which message it is, so its words
 * can be marked and quoted (`reply-selection`), and shows the reader's `marks`.
 *
 * Memoized: while a reply streams the transcript re-renders every frame, and
 * settled turns (stable message objects) need not re-render with it.
 */
export const ChatMessageItem = memo(function ChatMessageItem({
  message,
  streaming = false,
  pendingStatus,
  latest = false,
  onRetry,
  onEdit,
  keepable = false,
  marks,
  continuesPassage = false,
  onShowQuote,
}: {
  message: ChatMessage;
  streaming?: boolean;
  pendingStatus?: string;
  /** The transcript's last message: its actions stay on screen. */
  latest?: boolean;
  onRetry?: () => void;
  /** Answer this question afresh with new text; returns false when refused. */
  onEdit?: (messageId: string, text: string) => boolean;
  /** The question asked last: it can be kept among the saved questions. */
  keepable?: boolean;
  /** The reader's marks on this reply. */
  marks?: readonly AnswerMark[];
  /** A question about the passage the question before it asked about: its quote is not repeated. */
  continuesPassage?: boolean;
  /** Show the words of an earlier reply this question answers to. */
  onShowQuote?: (quote: ChatQuoteAttachment) => void;
}) {
  if (message.role === "user") {
    return (
      <UserMessage
        message={message}
        latest={latest}
        onRetry={onRetry}
        onEdit={onEdit}
        keepable={keepable}
        continuesPassage={continuesPassage}
        onShowQuote={onShowQuote}
      />
    );
  }
  // Only a saved reply is marked or quoted: a streaming one is still being
  // written, and one that failed is not kept.
  const saved = !streaming && !message.error && !!message.id;

  // Messages persisted before parts existed carry only `content`; a failed
  // turn that produced nothing carries neither (the error row is its body).
  const rawParts: ChatAssistantPart[] =
    message.parts && message.parts.length > 0
      ? message.parts
      : message.content
        ? [{ type: "text", text: message.content }]
        : [];
  const lastPart = rawParts.at(-1);
  // Settled turns also drop reasoning paragraphs a later round repeated.
  const visibleParts = groupChatActivity(rawParts, { dedupeThought: !streaming });

  return (
    <div
      className="group/message flex max-w-full flex-col gap-2"
      {...{ [CHAT_MESSAGE_ATTR]: message.id }}
      {...(saved ? { [ANSWER_MESSAGE_ATTR]: message.id } : {})}
    >
      {visibleParts.length > 0 && (
        // As far apart as the blocks of the prose: a figure between two paragraphs stands among them.
        <div className="flex max-w-full flex-col gap-3.5">
          {visibleParts.map((part, index) => {
            if (part.type === "activity") {
              return (
                <ChatActivity
                  key="activity"
                  part={part}
                  streaming={streaming}
                  thinking={streaming && lastPart?.type === "thinking"}
                  pendingStatus={streaming ? pendingStatus : undefined}
                />
              );
            }
            if (part.type === "reference") {
              return <ReferenceStack key={part.id} part={part} />;
            }
            if (part.type === "figure") {
              return <ReplyFigure key={part.id} figure={part.figure} />;
            }
            if (part.type === "interaction") {
              return <ChatInteractionPrompt key={part.id} part={part} />;
            }
            return (
              <div key={index} className="max-w-full" {...{ [CHAT_WORDS_ATTR]: "" }}>
                <Markdown settled={!streaming} marks={saved ? marks : undefined}>
                  {part.text}
                </Markdown>
                {streaming && part === lastPart && <span className="ra-chat-caret" aria-hidden="true" />}
              </div>
            );
          })}
        </div>
      )}
      {message.error && <ChatMessageError code={message.errorCode} onRetry={onRetry} />}
      {!streaming && (
        <ChatMessageActions
          text={message.content || undefined}
          // A failed turn retries via its error row — don't double the affordance.
          onRetry={message.error ? undefined : onRetry}
          persistent={latest}
        />
      )}
    </div>
  );
});

/**
 * The reader's own turn. Editing swaps the chip for an in-place editor; it
 * closes when the turn stops being editable (a reply started streaming, or a
 * later question took its place), so it never reopens stale.
 */
function UserMessage({
  message,
  latest,
  onRetry,
  onEdit,
  keepable,
  continuesPassage,
  onShowQuote,
}: {
  message: ChatMessage;
  latest: boolean;
  onRetry?: () => void;
  onEdit?: (messageId: string, text: string) => boolean;
  keepable: boolean;
  continuesPassage: boolean;
  onShowQuote?: (quote: ChatQuoteAttachment) => void;
}) {
  const [editing, setEditing] = useState(false);
  if (editing && !onEdit) setEditing(false);
  const hasText = message.content.trim().length > 0;
  const hasAttachments = !!message.attachments?.length;

  return (
    <div className="group/message flex flex-col items-end gap-1.5" {...{ [CHAT_MESSAGE_ATTR]: message.id }}>
      {message.attachments?.map((attachment, i) =>
        attachment.kind === "image" ? (
          <ChatImageAttachment key={i} attachment={attachment} />
        ) : attachment.kind === "quote" ? (
          <AttachmentChip
            key={i}
            attachment={attachment}
            onShow={onShowQuote && (() => onShowQuote(attachment))}
            className="max-w-[90%]"
          />
        ) : continuesPassage ? null : (
          <AttachmentChip key={i} attachment={attachment} className="max-w-[90%]" />
        ),
      )}
      {editing && onEdit ? (
        <ChatMessageEditor
          initialText={message.content}
          allowEmpty={hasAttachments}
          onSubmit={(text) => {
            if (!onEdit(message.id, text)) return false;
            setEditing(false);
            return true;
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <>
          {/* Your own turn is content too — it sizes with the reply below it,
              not with the chrome. */}
          {hasText && (
            <div
              {...{ [CHAT_WORDS_ATTR]: "" }}
              className="ra-content-type max-w-[90%] whitespace-pre-wrap rounded-surface bg-fill-strong px-3 py-2 text-fg"
            >
              {message.content}
            </div>
          )}
          <div className="flex max-w-full flex-wrap items-center justify-end gap-x-3 pointer-coarse:gap-x-4">
            <ChatMessageActions
              text={hasText ? message.content : undefined}
              onEdit={onEdit ? () => setEditing(true) : undefined}
              onRetry={onRetry}
              persistent={latest}
              align="end"
            />
            {keepable && hasText && <KeepQuestion text={message.content} />}
          </div>
        </>
      )}
    </div>
  );
}
