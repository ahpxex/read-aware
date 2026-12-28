import { useCallback, useState } from "react";
import type { NoteCardProps } from "@/features/annotations";
import { useTranslation } from "@/i18n";
import { AttachmentChip } from "../components/AttachmentChip";
import type { ChatQuoteAttachment, ChatSelectionAttachment } from "../lib/chat-types";
import { passageNoteKey } from "../lib/conversation-notes";
import { isAIConfigured } from "./useAIConfigured";
import { useAskAiEnabled } from "./useAskAiEnabled";
import { usePlaceChat } from "./usePlaceChat";
import { usePlaceThread } from "./usePlaceThread";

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
  const { t } = useTranslation("ai");
  const enabled = useAskAiEnabled() && !held;
  const chat = usePlaceChat(passage?.cfiRange ? passageNoteKey(passage.cfiRange) : null);
  const [quote, setQuote] = useState<ChatQuoteAttachment | null>(null);
  const [focusRequests, setFocusRequests] = useState(0);
  const replyTo = useCallback((words: ChatQuoteAttachment) => {
    setQuote(words);
    setFocusRequests((count) => count + 1);
  }, []);

  const { exchanges, listRef, notice, menus } = usePlaceThread(chat, enabled ? replyTo : undefined);

  if (!chat || !passage) return { focusRequests };
  const words = text.trim();
  // A passage not talked about yet can be handed over without a word; after that it takes some.
  const says = words.length > 0 || quote !== null || exchanges.length === 0;
  return {
    focusRequests,
    exchanges,
    threadRef: listRef,
    quote: quote && (
      <AttachmentChip attachment={quote} onRemove={() => setQuote(null)} className="bg-transparent p-0" />
    ),
    talk: enabled
      ? {
          disabled: chat.isLoading || chat.answeringElsewhere || !says,
          onTalk: () => {
            if (!isAIConfigured()) return onUnconfigured();
            if (!chat.send(words, [{ kind: "selection", ...passage }, ...(quote ? [quote] : [])])) return;
            setQuote(null);
            onSent();
          },
          onStop: chat.answering ? chat.stop : undefined,
          hint: chat.answeringElsewhere && words ? t("note.talkBusy") : undefined,
        }
      : undefined,
    threadNotice: notice && <div className="mb-2">{notice}</div>,
    overlay: menus,
  };
}
