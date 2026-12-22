import type { ConversationExchange } from "../lib/conversation-notes";
import type { AnswerMark } from "../lib/conversation-store";
import { quoteOf } from "../lib/message-attachments";
import { AttachmentChip } from "./AttachmentChip";
import { Markdown } from "./Markdown";

/**
 * One question and its answer, as a passage's note card shows them: the
 * reader's question in their own words, under the words of an earlier answer
 * it replies to, then the answer, with the reader's
 * marks on it. A question that only pointed at the passage shows its answer
 * alone; one that went unanswered shows the question alone.
 */
export function NoteExchange({
  exchange,
  marks,
}: {
  exchange: ConversationExchange;
  /** The reader's marks on the answers, by message. */
  marks?: ReadonlyMap<string, readonly AnswerMark[]>;
}) {
  const question = exchange.question.content.trim();
  const quote = quoteOf(exchange.question);
  const answers = exchange.answers.filter((answer) => answer.content.trim());
  return (
    <div className="flex flex-col gap-1.5">
      {quote && <AttachmentChip attachment={quote} />}
      {question && <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">{question}</p>}
      {answers.map((answer) => (
        <Markdown key={answer.id} variant="note" settled marks={marks?.get(answer.id)}>
          {answer.content}
        </Markdown>
      ))}
    </div>
  );
}
