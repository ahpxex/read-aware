import { useEffect, useMemo, useState } from "react";
import { AppError, type ReadingAiAction } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { readingRuntime } from "@/domain/reading-runtime";
import { readingAiActions } from "@/services/reading-ai-runtime";
import { createLogger } from "@/platform/logger";
import { describeError } from "@/i18n";
import { useOpenAISettings } from "./useOpenAISettings";

const log = createLogger("reading-ai-action");
export function useReadingAiControls(active: boolean, selectionId?: string | null) {
  const { toast } = useToast();
  const manageQuestions = useOpenAISettings("ai/questions");
  const [session, setSession] = useState(() => readingRuntime.snapshot());
  useEffect(() => (active ? readingRuntime.observe(setSession) : undefined), [active]);
  return useMemo(() => {
    const noPassage =
      session.status !== "ready" ||
      !session.selection?.text.trim() ||
      (selectionId !== undefined && selectionId !== session.selection?.id);
    const samePassage = () => {
      if (selectionId !== undefined && selectionId !== readingRuntime.snapshot().selection?.id)
        throw new AppError("reader/superseded", "Selection menu target changed");
    };
    return {
      /** A book is open and ready to be asked about. */
      ready: session.status === "ready",
      /** No words to ask about. */
      noPassage,
      disabled: (action: ReadingAiAction) =>
        action === "summarizeChapter" ? session.status !== "ready" || !session.location?.href : noPassage,
      run: async (action: ReadingAiAction, signal?: AbortSignal) => {
        if (action !== "summarizeChapter") samePassage();
        return readingAiActions.run(action, undefined, signal);
      },
      /** Asks a saved question of the passage. */
      ask: async (text: string, signal?: AbortSignal) => {
        samePassage();
        return readingAiActions.ask(text, signal);
      },
      /** Goes to where the saved questions are written. */
      manageQuestions,
      report: (error: unknown) => {
        log.warn("Reading AI action failed", error);
        toast({ variant: "destructive", description: describeError(error).body });
      },
    };
  }, [session, selectionId, toast, manageQuestions]);
}
