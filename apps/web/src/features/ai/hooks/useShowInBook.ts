import { useCallback } from "react";
import type { FigureSource, ReadingTarget } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { findPassage } from "@/domain/library";
import { readingRuntime } from "@/domain/reading-runtime";
import { describeError, useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";
import { useBookChat } from "../components/BookChatProvider";

const log = createLogger("chat-figure");

/** Takes the reader to where the book says something a figure shows, opening the book when it is not the one open. */
export function useShowInBook() {
  const { t } = useTranslation("ai");
  const { toast } = useToast();
  const showPage = useBookChat()?.onShowPage;
  const go = useCallback(
    async (find: () => ReadingTarget | Promise<ReadingTarget>) => {
      try {
        await readingRuntime.navigate(await find(), undefined, "user");
        showPage?.();
      } catch (error) {
        log.warn("Could not go to a figure's place in the book", error);
        toast({
          variant: "destructive",
          title: t("chat.figures.showInBookFailed"),
          description: describeError(error).body,
        });
      }
    },
    [showPage, t, toast],
  );
  return {
    showSource: useCallback((source: FigureSource) => go(() => findPassage(source, "user")), [go]),
    showLocation: useCallback((target: ReadingTarget) => go(() => target), [go]),
  };
}
