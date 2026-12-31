import type { ConversationTarget } from "@read-aware/core";
import type { ChatAttachment, ChatImageAttachment, ChatQuoteAttachment, ChatSelectionAttachment } from "./chat-types";

/**
 * What the reader has put into one conversation's composer and not sent: the
 * typed text, the images staged for the message, the passage it asks about
 * (book conversations only; a global thread never has one), and the words of
 * an earlier reply it answers to.
 *
 * The passage outlives a send: what the reader asks next, until they remove
 * it or pick another passage, is a follow-up on the same passage and joins its
 * thread. `passageAsked` records that it has been asked about once, so the
 * passage alone no longer makes a message: a follow-up needs words or images.
 * A quote is of the one message: it goes with it.
 */
export interface ComposerDraft {
  readonly text: string;
  readonly images: readonly ChatImageAttachment[];
  readonly passage: ChatSelectionAttachment | null;
  readonly passageAsked: boolean;
  readonly quote: ChatQuoteAttachment | null;
}

export const EMPTY_COMPOSER_DRAFT: ComposerDraft = Object.freeze({
  text: "",
  images: Object.freeze([]),
  passage: null,
  passageAsked: false,
  quote: null,
});

/**
 * What a composer writes into: a conversation, or one place of a book's
 * (`placeKey`), whose thread has a composer of its own beside the chat's.
 */
export type ComposerTarget = ConversationTarget & { place?: string };

/** A composer's draft key: a book's conversation, a place in it and a global thread never share one. */
export function composerDraftKey({ kind, id, place }: ComposerTarget): string {
  return place ? `${kind}:${id}:${place}` : `${kind}:${id}`;
}

export function isEmptyComposerDraft(draft: ComposerDraft): boolean {
  return draft.text.length === 0 && draft.images.length === 0 && draft.passage === null && draft.quote === null;
}

/** A draft with `passage` to ask about: a new passage starts a new thread, so it has not been asked yet. */
export function withComposerPassage(draft: ComposerDraft, passage: ChatSelectionAttachment | null): ComposerDraft {
  return { ...draft, passage, passageAsked: false };
}

/**
 * A draft answering to words of a reply. The question goes on with what that
 * reply was about (`passage`, null for a reply about the chapter or the
 * book), so the composer carries that passage; one the reader picked and has
 * not asked about yet is kept, since that is what they are asking about.
 */
export function withComposerQuote(
  draft: ComposerDraft,
  quote: ChatQuoteAttachment | null,
  passage: ChatSelectionAttachment | null = null,
): ComposerDraft {
  if (!quote || (draft.passage && !draft.passageAsked)) return { ...draft, quote };
  return { ...draft, quote, passage, passageAsked: passage !== null };
}

/** Whether the draft makes a message: words, images, a quote, or a passage not asked about yet. */
export function composerDraftSends(draft: ComposerDraft): boolean {
  return (
    draft.text.trim().length > 0 ||
    draft.images.length > 0 ||
    draft.quote !== null ||
    (draft.passage !== null && !draft.passageAsked)
  );
}

/** The draft once it was sent: the words, images and quote went, the passage stays for follow-ups. */
export function sentComposerDraft(draft: ComposerDraft): ComposerDraft {
  if (!draft.passage) return EMPTY_COMPOSER_DRAFT;
  return { ...EMPTY_COMPOSER_DRAFT, passage: draft.passage, passageAsked: true };
}

/** The draft once a saved question was asked with what it carries: words being typed are for the next message. */
export function askedComposerDraft(draft: ComposerDraft): ComposerDraft {
  return { ...sentComposerDraft(draft), text: draft.text };
}

/** A draft with words a plugin supplied: after what is typed already, on a line of their own. */
export function withComposerWords(draft: ComposerDraft, words: string): ComposerDraft {
  const typed = draft.text.trimEnd();
  return { ...draft, text: typed ? `${typed}\n${words}` : words };
}

/** The attachments a draft sends with its text: the passage, the quote, then the images in staged order. */
export function composerDraftAttachments(draft: ComposerDraft): ChatAttachment[] {
  return [...(draft.passage ? [draft.passage] : []), ...(draft.quote ? [draft.quote] : []), ...draft.images];
}

/**
 * `drafts` with the draft under `key` changed by `change`. A draft left empty
 * is dropped, so the map holds only conversations with something unsent; an
 * unchanged draft returns the same map.
 */
export function withComposerDraft(
  drafts: ReadonlyMap<string, ComposerDraft>,
  key: string,
  change: (draft: ComposerDraft) => ComposerDraft,
): ReadonlyMap<string, ComposerDraft> {
  const current = drafts.get(key) ?? EMPTY_COMPOSER_DRAFT;
  const next = change(current);
  if (next === current) return drafts;
  const updated = new Map(drafts);
  if (isEmptyComposerDraft(next)) updated.delete(key);
  else updated.set(key, next);
  return updated;
}
