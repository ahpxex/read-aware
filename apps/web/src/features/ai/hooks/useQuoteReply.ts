import { useCallback, type RefObject } from "react";
import { useSetAtom } from "jotai";
import type { ConversationTarget } from "@read-aware/core";
import type { ChatMessage, ChatQuoteAttachment } from "../lib/chat-types";
import { withComposerQuote } from "../lib/composer-draft";
import { replyPassage } from "../lib/conversation-notes";
import { updateComposerDraftAtom } from "../state/composer-drafts";

/**
 * Answering to words of a reply: they go into the conversation's composer,
 * which takes the caret. The question goes on with what that reply was about,
 * so in a book its passage comes along and the question joins the passage's
 * thread.
 */
export function useQuoteReply(
  { kind, id }: ConversationTarget,
  messages: readonly ChatMessage[],
  composerRef: RefObject<{ focus: (origin?: "user") => void } | null>,
): (quote: ChatQuoteAttachment) => void {
  const updateDraft = useSetAtom(updateComposerDraftAtom);
  return useCallback(
    (quote) => {
      const passage = replyPassage(messages, quote.messageId);
      updateDraft({ kind, id }, (draft) => withComposerQuote(draft, quote, passage));
      composerRef.current?.focus("user");
    },
    [composerRef, id, kind, messages, updateDraft],
  );
}
