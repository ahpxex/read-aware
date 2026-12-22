import type { ChatAttachment, ChatMessage, ChatQuoteAttachment, ChatSelectionAttachment } from "./chat-types";

/** The book passage a question asks about. */
export const passageOf = (message: Pick<ChatMessage, "attachments">): ChatSelectionAttachment | undefined =>
  message.attachments?.find((item): item is ChatSelectionAttachment => item.kind === "selection");

/** The words of an earlier reply a question answers to. */
export const quoteOf = (message: Pick<ChatMessage, "attachments">): ChatQuoteAttachment | undefined =>
  message.attachments?.find((item): item is ChatQuoteAttachment => item.kind === "quote");

/** A message's passages and quotes as the agent takes them: book text and the assistant's own words, kept apart. */
export function agentTurnContext(attachments: readonly ChatAttachment[] | undefined) {
  const quotes = attachments?.filter((item) => item.kind === "quote").map((item) => ({ text: item.text }));
  return {
    attachments: attachments
      ?.filter((item) => item.kind === "selection")
      .map((item) => ({
        text: item.text,
        anchor: item.cfiRange ?? undefined,
        chapter: item.chapterHref ?? undefined,
      })),
    ...(quotes?.length ? { quotes } : {}),
  };
}
