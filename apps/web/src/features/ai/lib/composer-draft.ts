import type { ConversationTarget } from "@read-aware/core";
import type { ChatAttachment, ChatImageAttachment, ChatSelectionAttachment } from "./chat-types";

/**
 * What the reader has put into one conversation's composer and not sent: the
 * typed text, the images staged for the message, and the passage it asks
 * about (book conversations only; a global thread never has one).
 */
export interface ComposerDraft {
  readonly text: string;
  readonly images: readonly ChatImageAttachment[];
  readonly passage: ChatSelectionAttachment | null;
}

export const EMPTY_COMPOSER_DRAFT: ComposerDraft = Object.freeze({
  text: "",
  images: Object.freeze([]),
  passage: null,
});

/** A conversation's draft key: a book's conversation and a global thread never share one. */
export function composerDraftKey(target: ConversationTarget): string {
  return `${target.kind}:${target.id}`;
}

export function isEmptyComposerDraft(draft: ComposerDraft): boolean {
  return draft.text.length === 0 && draft.images.length === 0 && draft.passage === null;
}

/** The attachments a draft sends with its text: the passage first, then the images in staged order. */
export function composerDraftAttachments(draft: ComposerDraft): ChatAttachment[] {
  return [...(draft.passage ? [draft.passage] : []), ...draft.images];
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
