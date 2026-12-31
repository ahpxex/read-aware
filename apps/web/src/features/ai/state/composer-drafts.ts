import { atom } from "jotai";
import {
  composerDraftKey,
  EMPTY_COMPOSER_DRAFT,
  isEmptyComposerDraft,
  withComposerDraft,
  type ComposerDraft,
  type ComposerTarget,
} from "../lib/composer-draft";

/**
 * Every conversation's unsent composer, by conversation (`composerDraftKey`).
 * The composer shows the draft of the conversation on screen, so switching
 * global threads, or reading another book, leaves each one's draft where it
 * was; sending clears only the sent conversation's draft, and deleting a
 * thread drops its draft with it.
 *
 * Kept for the session, in memory: nothing in the app persists unsent chat
 * input, and a draft is not business state for the event log.
 */
export const composerDraftsAtom = atom<ReadonlyMap<string, ComposerDraft>>(new Map());

/** Change one conversation's draft; a draft left empty is dropped. */
export const updateComposerDraftAtom = atom(
  null,
  (_get, set, target: ComposerTarget, change: (draft: ComposerDraft) => ComposerDraft) => {
    set(composerDraftsAtom, (drafts) => withComposerDraft(drafts, composerDraftKey(target), change));
  },
);

/** Drop one conversation's draft: it was sent, or its thread was deleted. Answers with it, for a delete to be undone. */
export const discardComposerDraftAtom = atom(null, (get, set, target: ComposerTarget): ComposerDraft => {
  const draft = get(composerDraftsAtom).get(composerDraftKey(target)) ?? EMPTY_COMPOSER_DRAFT;
  set(updateComposerDraftAtom, target, () => EMPTY_COMPOSER_DRAFT);
  return draft;
});

/** Put a dropped draft back, unless something has been written there since. */
export const restoreComposerDraftAtom = atom(null, (_get, set, target: ComposerTarget, dropped: ComposerDraft) => {
  set(updateComposerDraftAtom, target, (draft) => (isEmptyComposerDraft(draft) ? dropped : draft));
});

/**
 * Put `text` into a conversation's composer for the reader to edit and send:
 * a welcome suggestion, or a plugin's or the agent's proposed message. Refused
 * (false) when the reader has already typed something there.
 */
export const adoptComposerDraftAtom = atom(null, (get, set, target: ComposerTarget, text: string): boolean => {
  if (get(composerDraftsAtom).get(composerDraftKey(target))?.text) return false;
  set(updateComposerDraftAtom, target, (draft) => ({ ...draft, text }));
  return true;
});
