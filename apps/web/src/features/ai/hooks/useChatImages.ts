import { useEffect, useRef, useState } from "react";
import { useSetAtom, useStore } from "jotai";
import { AppError, MODEL_IMAGES_MAX_COUNT } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { describeError } from "@/i18n";
import { createLogger } from "@/platform/logger";
import { storeChatImage } from "../lib/chat-image";
import type { ChatImageAttachment } from "../lib/chat-types";
import { composerDraftKey, type ComposerTarget } from "../lib/composer-draft";
import { composerDraftsAtom, updateComposerDraftAtom } from "../state/composer-drafts";

const log = createLogger("chat-images");

/**
 * Staging images into the draft of the conversation `target` names. An image
 * still being stored when the reader moves to another conversation lands in
 * the draft it was added to, not the one now on screen; leaving the chat
 * surface altogether abandons it.
 */
export function useChatImages(target: ComposerTarget) {
  const store = useStore();
  const update = useSetAtom(updateComposerDraftAtom);
  // One staging at a time per conversation, by draft key.
  const active = useRef(new Map<string, AbortController>());
  const [staging, setStaging] = useState<ReadonlySet<string>>(() => new Set());
  const { toast } = useToast();
  useEffect(() => {
    const controllers = active.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
    };
  }, []);

  const key = composerDraftKey(target);

  async function add(files: File[]) {
    const into: ComposerTarget = { kind: target.kind, id: target.id, place: target.place };
    const intoKey = key;
    if (active.current.has(intoKey)) return;
    const controller = new AbortController();
    active.current.set(intoKey, controller);
    setStaging((current) => new Set(current).add(intoKey));
    try {
      const staged = store.get(composerDraftsAtom).get(intoKey)?.images.length ?? 0;
      if (staged + files.length > MODEL_IMAGES_MAX_COUNT)
        throw new AppError("ai/image-budget-exceeded", "At most four images per message");
      const prepared: ChatImageAttachment[] = [];
      for (const file of files) prepared.push(await storeChatImage(file, controller.signal));
      if (!controller.signal.aborted) update(into, (draft) => ({ ...draft, images: [...draft.images, ...prepared] }));
    } catch (error) {
      if (!controller.signal.aborted) {
        log.warn("Image attachment failed", error);
        toast({ variant: "destructive", description: describeError(error).body });
      }
    } finally {
      active.current.delete(intoKey);
      if (!controller.signal.aborted)
        setStaging((current) => {
          const next = new Set(current);
          next.delete(intoKey);
          return next;
        });
    }
  }

  return {
    /** An image is being stored for this conversation's draft. */
    loading: staging.has(key),
    add,
  };
}
