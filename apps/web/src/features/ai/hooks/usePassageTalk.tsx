import { useCallback, useMemo, useRef, useState } from "react";
import { InlineError } from "@read-aware/ui";
import type { NoteCardExchange, NoteCardProps } from "@/features/annotations";
import { useTranslation } from "@/i18n";
import { AttachmentChip } from "../components/AttachmentChip";
import { useBookChat } from "../components/BookChatProvider";
import { NoteExchange } from "../components/NoteExchange";
import { ReplyMenus } from "../components/ReplyMenus";
import type { ChatQuoteAttachment, ChatSelectionAttachment } from "../lib/chat-types";
import { passageNoteKey } from "../lib/conversation-notes";
import { quotedRange } from "../lib/reply-selection";
import { isAIConfigured } from "./useAIConfigured";
import { useAskAiEnabled } from "./useAskAiEnabled";
import { usePlaceChat } from "./usePlaceChat";
import { useReplySelection } from "./useReplySelection";
import { useRevealAnswer } from "./useRevealAnswer";

/** What talking the passage over gives its note card. */
export type PassageTalk = Pick<
  NoteCardProps,
  "exchanges" | "talk" | "quote" | "threadRef" | "threadNotice" | "overlay"
> & {
  /** How often the talk asked for the caret: answering to an answer's words goes on in the field. */
  focusRequests: number;
};

/**
 * Talking a passage over in its note card: what was said about it in the
 * book's conversation, the answer as it comes, the menu over the answers'
 * words, and sending what the card's field holds. `onSent` runs once the
 * conversation took the words, which are then no longer a note to save.
 *
 * With no AI connected yet there is nobody to answer: `onUnconfigured` takes
 * the reader where connecting one is explained.
 */
export function usePassageTalk({
  passage,
  text,
  held,
  onSent,
  onUnconfigured,
}: {
  /** The card's passage; null while there is none. */
  passage: Omit<ChatSelectionAttachment, "kind"> | null;
  text: string;
  /** What was said can be read, but nothing more said: the passage's book was removed. */
  held: boolean;
  onSent: () => void;
  onUnconfigured: () => void;
}): PassageTalk {
  const { t } = useTranslation(["ai", "common"]);
  const enabled = useAskAiEnabled() && !held;
  const book = useBookChat()?.book;
  const chat = usePlaceChat(passage?.cfiRange ? passageNoteKey(passage.cfiRange) : null);
  const [quote, setQuote] = useState<ChatQuoteAttachment | null>(null);
  const [focusRequests, setFocusRequests] = useState(0);
  const replyTo = useCallback((words: ChatQuoteAttachment) => {
    setQuote(words);
    setFocusRequests((count) => count + 1);
  }, []);

  const [list, setList] = useState<HTMLUListElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const threadRef = useCallback((node: HTMLUListElement | null) => {
    listRef.current = node;
    setList(node);
  }, []);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const { target, anchorRect, targetRange, finish, pointAt } = useReplySelection({
    viewport: list,
    contentRef: listRef,
    menuRef,
    revision: chat?.marks.byMessage,
  });
  const showQuote = useCallback(
    (shown: ChatQuoteAttachment) => {
      const range = listRef.current && quotedRange(listRef.current, shown.messageId, shown.text);
      if (range) pointAt(range);
    },
    [pointAt],
  );
  const answering = chat?.answering ? (chat.exchanges.at(-1)?.question.id ?? null) : null;
  useRevealAnswer(list, answering);

  const exchanges = chat?.exchanges;
  const marks = chat?.marks.byMessage;
  const remove = chat?.remove;
  const cards = useMemo(
    (): NoteCardExchange[] =>
      (exchanges ?? []).map((exchange) => ({
        id: exchange.question.id,
        askedAt: exchange.question.createdAt,
        body: <NoteExchange exchange={exchange} marks={marks} onShowQuote={showQuote} />,
        onDelete: exchange.live || !remove ? undefined : () => remove(exchange),
      })),
    [exchanges, marks, remove, showQuote],
  );

  if (!chat || !passage) return { focusRequests };
  const words = text.trim();
  // A passage not talked about yet can be handed over without a word; after that it takes some.
  const says = words.length > 0 || quote !== null || cards.length === 0;
  const failure = chat.loadFailure ?? chat.saveFailure;
  return {
    focusRequests,
    exchanges: cards,
    threadRef,
    quote: quote && <AttachmentChip attachment={quote} onRemove={() => setQuote(null)} />,
    talk: enabled
      ? {
          disabled: chat.busy || !says,
          onTalk: () => {
            if (!isAIConfigured()) return onUnconfigured();
            if (!chat.send(words, [{ kind: "selection", ...passage }, ...(quote ? [quote] : [])])) return;
            setQuote(null);
            onSent();
          },
          onStop: chat.answering ? chat.stop : undefined,
          hint: chat.busy && !chat.answering && !chat.loadFailure && words ? t("ai:note.talkBusy") : undefined,
        }
      : undefined,
    threadNotice: failure && (
      <div className="mb-2">
        <InlineError
          compact
          title={chat.loadFailure ? undefined : t("ai:chat.notSaved")}
          onRetry={failure.retryable ? (chat.loadFailure ? chat.retryLoad : chat.retrySave) : undefined}
          retryLabel={t("common:errorBoundary.retry")}
        >
          {failure.body}
        </InlineError>
      </div>
    ),
    overlay: (
      <ReplyMenus
        menuRef={menuRef}
        target={target}
        anchorRect={anchorRect}
        targetRange={targetRange}
        onDone={finish}
        marks={chat.marks}
        onQuote={enabled ? replyTo : undefined}
        book={book}
      />
    ),
  };
}
