import { useCallback } from "react";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";

const log = createLogger("undo");

/** Long enough to read what went and to reach the button; the notice waits while the pointer or the keyboard is on it. */
const UNDO_MS = 8000;
/** A reader clearing out a list keeps the last few within reach, not a column of them. */
const MOST_AT_ONCE = 3;
/** The undo notices on screen, oldest first, whoever offered them. */
const offered: { dismiss(): void; place?: string }[] = [];

export type UndoOffer = {
  /** What happened: "Note deleted". */
  title: string;
  /** Words of what was deleted, to tell it by. */
  quote?: string;
  /** Where it was, when only one can be there: taken away again, it is offered back once, as it was last. */
  place?: string;
  /** Put it back as it was. */
  undo: () => Promise<unknown>;
};

/**
 * What was deleted goes at once, and can be had back for a few seconds: the
 * notice says what went and offers to undo it. An undo that fails says so.
 */
export function useUndoNotice(): (offer: UndoOffer) => void {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  return useCallback(
    ({ title, quote, place, undo }: UndoOffer) => {
      if (place) offered.find((notice) => notice.place === place)?.dismiss();
      while (offered.length >= MOST_AT_ONCE) offered[0]!.dismiss();
      const words = quote?.replace(/\s+/g, " ").trim();
      const notice = toast({
        title,
        description: words ? <span className="line-clamp-2">{words}</span> : undefined,
        duration: UNDO_MS,
        action: {
          label: t("undo.action"),
          onClick: () => {
            undo().catch((error: unknown) => {
              log.error("undoing a delete failed", error);
              toast({ variant: "destructive", title: t("undo.failed"), description: describeError(error).body });
            });
          },
        },
        onDismiss: () => {
          const at = offered.indexOf(entry);
          if (at >= 0) offered.splice(at, 1);
        },
      });
      const entry = { dismiss: notice.dismiss, place };
      offered.push(entry);
    },
    [t, toast],
  );
}
