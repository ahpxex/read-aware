import { useCallback, useMemo } from "react";
import { useToast } from "@read-aware/ui";
import { bindSystemTextHandlers, documentRangePlacement, useSystemTextFailure } from "@/features/selection";
import type { SelectionActionInput } from "@/features/plugins";
import { useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";
import { lookUpText, openTextApp, shareText } from "@/platform/text-services";

const log = createLogger("chat-copy");

/**
 * What any words of a conversation can be handed to: the clipboard, the
 * plugins' selection actions (in a book's conversation: they work on a book)
 * and the operating system's text services. With no words, nothing.
 */
export function useReplyTextActions({
  text,
  context,
  book,
  rangeOf,
}: {
  text: string;
  context?: string;
  book?: SelectionActionInput["book"];
  /** The words as they are drawn, for the system dictionary to point at. */
  rangeOf: () => Range | null;
}) {
  const { t } = useTranslation("ai");
  const { toast } = useToast();
  const fail = useSystemTextFailure();

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      log.warn("Could not copy words of the conversation", error);
      toast({ variant: "destructive", description: t("chat.copyWordsFailed") });
      return false;
    }
  }, [t, text, toast]);

  const pluginInput = useMemo<SelectionActionInput | null>(
    () =>
      book && text
        ? { text, context, cfiRange: null, range: null, chapterHref: null, book, source: "conversation" }
        : null,
    [book, context, text],
  );

  const systemText = text
    ? bindSystemTextHandlers(
        { text, cfiRange: null, anchorRect: null },
        {
          lookUpText,
          shareText,
          openTextApp,
          fail,
          placementOf: () => {
            const range = rangeOf();
            const placement = range && documentRangePlacement(range);
            return placement ?? { anchor: { left: innerWidth / 2, top: innerHeight / 2, width: 1, height: 1 } };
          },
        },
      )
    : null;

  return { copy, pluginInput, systemText };
}
