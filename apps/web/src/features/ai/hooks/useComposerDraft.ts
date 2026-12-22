import { useCallback, useMemo } from "react";
import { atom, useAtomValue, useSetAtom } from "jotai";
import type { ConversationTarget } from "@read-aware/core";
import {
  composerDraftKey,
  EMPTY_COMPOSER_DRAFT,
  sentComposerDraft,
  withComposerPassage,
  withComposerQuote,
  type ComposerDraft,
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
  /** Put `text` in an empty draft; false when the reader has typed something already. */
  adopt: (text: string) => boolean;
};

/**
 * The draft of the conversation `target` names, from the drafts every
 * conversation keeps (`composerDraftsAtom`). Following another target shows
 * that conversation's draft; the one left keeps its own.
 */
export function useComposerDraft(target: ConversationTarget): ComposerDraftControls {
  const { kind, id } = target;
  // A view of the shared map: only a change to this conversation's draft
  // re-renders the composer, not typing in another one.
  const draftAtom = useMemo(
    () => atom((get) => get(composerDraftsAtom).get(composerDraftKey({ kind, id })) ?? EMPTY_COMPOSER_DRAFT),
    [kind, id],
  );
  const draft = useAtomValue(draftAtom);
  const update = useSetAtom(updateComposerDraftAtom);
  const adoptInto = useSetAtom(adoptComposerDraftAtom);

  const setText = useCallback(
    (text: string) => update({ kind, id }, (current) => ({ ...current, text })),
    [update, kind, id],
  );
  const removePassage = useCallback(
    () => update({ kind, id }, (current) => withComposerPassage(current, null)),
    [update, kind, id],
  );
  const removeQuote = useCallback(
    () => update({ kind, id }, (current) => withComposerQuote(current, null)),
    [update, kind, id],
  );
  const removeImage = useCallback(
    (index: number) =>
      update({ kind, id }, (current) => ({ ...current, images: current.images.filter((_, i) => i !== index) })),
    [update, kind, id],
  );
  const sent = useCallback(() => update({ kind, id }, sentComposerDraft), [update, kind, id]);
  const adopt = useCallback((text: string) => adoptInto({ kind, id }, text), [adoptInto, kind, id]);

  return { draft, setText, removePassage, removeQuote, removeImage, sent, adopt };
}
