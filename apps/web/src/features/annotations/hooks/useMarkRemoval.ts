import { useCallback } from "react";
import { useToast } from "@read-aware/ui";
import { useUndoNotice } from "@/hooks/useUndoNotice";
import { describeError, useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";
import { restoreAnnotation } from "../lib/annotation-db";
import { isReaderMark, type Annotation, type Highlight, type Note } from "../lib/annotation-types";

const log = createLogger("annotations");

/**
 * Offers a deleted mark or note back. `restore` puts it back where the store
 * alone is not enough (the page the reader is on draws it, too).
 */
export function useRemovedMarkNotice(): (removed: Highlight | Note, restore?: () => Promise<unknown>) => void {
  const { t } = useTranslation("common");
  const offerUndo = useUndoNotice();
  return useCallback(
    (removed, restore = () => restoreAnnotation(removed)) =>
      offerUndo({
        title: t(removed.type === "note" ? "undo.note" : "undo.mark"),
        quote: removed.type === "note" ? removed.content : removed.text,
        // A passage has one mark, and any number of notes.
        place: removed.type === "note" ? undefined : `${removed.bookId} ${removed.cfiRange ?? removed.id}`,
        undo: restore,
      }),
    [offerUndo, t],
  );
}

/** Deleting a mark or a note from a list of them: gone at once and offered back; a failure says so. */
export function useMarkRemoval(remove: (id: string) => Promise<Annotation | null>): (id: string) => void {
  const { t } = useTranslation("reader");
  const { toast } = useToast();
  const offerBack = useRemovedMarkNotice();
  return useCallback(
    (id: string) => {
      remove(id).then(
        (removed) => {
          if (removed && isReaderMark(removed)) offerBack(removed);
        },
        (error: unknown) => {
          log.error("deleting a mark failed", error);
          toast({
            variant: "destructive",
            title: t("annotations.deleteFailed"),
            description: describeError(error).body,
          });
        },
      );
    },
    [offerBack, remove, t, toast],
  );
}
