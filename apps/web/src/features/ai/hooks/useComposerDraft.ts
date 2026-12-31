import { useCallback, useMemo } from "react";
import { atom, useAtomValue, useSetAtom } from "jotai";
import {
  askedComposerDraft,
  composerDraftKey,
  EMPTY_COMPOSER_DRAFT,
  sentComposerDraft,
  withComposerPassage,
  withComposerQuote,
  withComposerWords,
  type ComposerDraft,
  type ComposerTarget,
} from "../lib/composer-draft";
import { adoptComposerDraftAtom, composerDraftsAtom, updateComposerDraftAtom } from "../state/composer-drafts";

export type ComposerDraftControls = {
  draft: ComposerDraft;
  setText: (text: string) => void;
  removePassage: () => void;
  removeQuote: () => void;
  removeImage: (index: number) => void;
  /** The draft was sent: its words, images and quote go, its passage stays for follow-ups. */
  sent: () => void;
  /** A saved question was asked with what the draft carries: the typed words stay. */
  asked: () => void;
  /** Put `text` in an empty draft; false when the reader has typed something already. */
  adopt: (text: string) => boolean;
  /** Put `words` after what is typed: into this conversation's draft, whichever is shown by then. */
  add: (words: string) => void;
};

/**
 * The draft of the conversation `target` names, from the drafts every
 * conversation keeps (`composerDraftsAtom`). Following another target shows
 * that conversation's draft; the one left keeps its own.
 */
export function useComposerDraft(target: ComposerTarget): ComposerDraftControls {
  const { kind, id, place } = target;
  // A view of the shared map: only a change to this conversation's draft
  // re-renders the composer, not typing in another one.
  const draftAtom = useMemo(
    () => atom((get) => get(composerDraftsAtom).get(composerDraftKey({ kind, id, place })) ?? EMPTY_COMPOSER_DRAFT),
    [kind, id, place],
  );
  const draft = useAtomValue(draftAtom);
  const update = useSetAtom(updateComposerDraftAtom);
  const adoptInto = useSetAtom(adoptComposerDraftAtom);

  const setText = useCallback(
    (text: string) => update({ kind, id, place }, (current) => ({ ...current, text })),
    [update, kind, id, place],
  );
  const removePassage = useCallback(
    () => update({ kind, id, place }, (current) => withComposerPassage(current, null)),
    [update, kind, id, place],
  );
  const removeQuote = useCallback(
    () => update({ kind, id, place }, (current) => withComposerQuote(current, null)),
    [update, kind, id, place],
  );
  const removeImage = useCallback(
    (index: number) =>
      update({ kind, id, place }, (current) => ({ ...current, images: current.images.filter((_, i) => i !== index) })),
    [update, kind, id, place],
  );
  const sent = useCallback(() => update({ kind, id, place }, sentComposerDraft), [update, kind, id, place]);
  const asked = useCallback(() => update({ kind, id, place }, askedComposerDraft), [update, kind, id, place]);
  const adopt = useCallback((text: string) => adoptInto({ kind, id, place }, text), [adoptInto, kind, id, place]);
  const add = useCallback(
    (words: string) => update({ kind, id, place }, (current) => withComposerWords(current, words)),
    [update, kind, id, place],
  );

  return { draft, setText, removePassage, removeQuote, removeImage, sent, asked, adopt, add };
}
