import { memo } from "react";
import { ArrowsClockwise } from "@phosphor-icons/react";
import { Button } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { LiveAnswer, PlaceExchange } from "../hooks/usePlaceChat";
import type { ChatAssistantPart, ChatMessage, ChatQuoteAttachment } from "../lib/chat-types";
import type { AnswerMark } from "../lib/conversation-store";
import { quoteOf } from "../lib/message-attachments";
import { ANSWER_MESSAGE_ATTR, CHAT_WORDS_ATTR } from "../lib/reply-selection";
import { AttachmentChip } from "./AttachmentChip";
import { ChatActivityStatus } from "./ChatActivityStatus";
import { ChatImageAttachment } from "./ChatImageAttachment";
import { ChatInteractionPrompt } from "./ChatInteractionPrompt";
import { ChatMessageError } from "./ChatMessageActions";
import { Markdown } from "./Markdown";
import { ReplyFigure } from "./figures/ReplyFigure";
import { ReferenceStack } from "./references/ReferenceStack";

const partsOf = (answer: ChatMessage): readonly ChatAssistantPart[] =>
  answer.parts?.length ? answer.parts : answer.content ? [{ type: "text", text: answer.content }] : [];

/** What a note shows of an answer: what it says, asks and points to, not the work behind it. */
const shown = (part: ChatAssistantPart) =>
  part.type === "text"
    ? part.text.trim().length > 0
    : part.type === "reference" || part.type === "figure" || part.type === "interaction";

function AnswerParts({
  parts,
  live = false,
  marks,
}: {
  parts: readonly ChatAssistantPart[];
  live?: boolean;
  marks?: readonly AnswerMark[];
}) {
  const last = parts.at(-1);
  return parts.map((part, index) => {
    if (!shown(part)) return null;
    if (part.type === "reference") return <ReferenceStack key={part.id} part={part} />;
    if (part.type === "figure") return <ReplyFigure key={part.id} figure={part.figure} />;
    if (part.type === "interaction") return <ChatInteractionPrompt key={part.id} part={part} />;
    if (part.type !== "text") return null;
    return (
      <div key={index} className="ra-chat-selectable max-w-full" {...{ [CHAT_WORDS_ATTR]: "" }}>
        <Markdown variant="note" settled={!live} marks={marks}>
          {part.text}
        </Markdown>
        {live && part === last && <span className="ra-chat-caret" aria-hidden="true" />}
      </div>
    );
  });
}

/** What the model is doing while no words of the answer come. */
function LiveAnswerStatus({ live }: { live: LiveAnswer }) {
  const { t } = useTranslation("ai");
  const last = live.parts.at(-1);
  const waitsForReader = last?.type === "interaction" && last.state === "pending";
  const speaking = last?.type === "text" && last.text.trim().length > 0;
  return speaking || waitsForReader ? null : <ChatActivityStatus label={live.status ?? t("chat.thinking")} />;
}

/**
 * One question and its answer, as notes on a place show them: the reader's
 * words, under the words of an earlier answer they reply to, then the answer,
 * as it is written or with the reader's marks on it. A question that only
 * pointed at the passage shows its answer alone. An answer that failed says
 * so while it can be asked for again, and so can one that never came.
 *
 * The words say which reply they are of (`reply-selection`), so a list of
 * these can offer marking and answering to them. Memoized, as the settled
 * ones stay as they are while another is answered.
 */
export const NoteExchange = memo(function NoteExchange({
  exchange,
  marks,
  onShowQuote,
}: {
  exchange: PlaceExchange;
  /** The reader's marks on the answers, by message. */
  marks?: ReadonlyMap<string, readonly AnswerMark[]>;
  /** Show the words of an earlier answer this question replies to. */
  onShowQuote?: (quote: ChatQuoteAttachment) => void;
}) {
  const { t } = useTranslation("ai");
  const { live, retry } = exchange;
  const question = exchange.question.content.trim();
  const quote = quoteOf(exchange.question);
  const images = exchange.question.attachments?.filter((item) => item.kind === "image") ?? [];
  const settledAnswer = (answer: ChatMessage) => {
    const parts = partsOf(answer);
    const failed = answer.error && retry;
    if (!failed && !parts.some(shown)) return null;
    return (
      <div
        key={answer.id}
        className="flex flex-col gap-1.5"
        {...(answer.error ? {} : { [ANSWER_MESSAGE_ATTR]: answer.id })}
      >
        <AnswerParts parts={parts} marks={marks?.get(answer.id)} />
        {failed && <ChatMessageError code={answer.errorCode} onRetry={retry} />}
      </div>
    );
  };
  // Under the id it is saved with: the finished answer is the same item, and what the reader opened in it stays open.
  const liveAnswer = live && (
    <div key={live.id} className="flex flex-col gap-1.5">
      <AnswerParts parts={live.parts} live />
      <LiveAnswerStatus live={live} />
    </div>
  );
  return (
    <div className="flex flex-col gap-1.5">
      {quote && (
        // Among notes the words stand on the bare surface, in line with what replies to them.
        <AttachmentChip
          attachment={quote}
          onShow={onShowQuote && (() => onShowQuote(quote))}
          className="bg-transparent p-0"
        />
      )}
      {images.map((image) => (
        <ChatImageAttachment key={image.cacheKey} attachment={image} />
      ))}
      {question && (
        <p
          className="ra-chat-selectable whitespace-pre-wrap break-words text-sm font-medium leading-relaxed text-fg"
          {...{ [CHAT_WORDS_ATTR]: "" }}
        >
          {question}
        </p>
      )}
      {[...exchange.answers.map(settledAnswer), liveAnswer]}
      {/* Stopped before a word came, or the app was closed meanwhile. */}
      {retry && !live && exchange.answers.length === 0 && (
        <Button variant="ghost" size="sm" onClick={retry} className="-ml-2 gap-1 self-start px-2 text-fg-muted">
          <ArrowsClockwise size={13} aria-hidden="true" />
          {t("chat.message.retry")}
        </Button>
      )}
    </div>
  );
});
