import { useEffect, useMemo, useState } from "react";
import { AppError, type ReadingAiAction } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { readingRuntime } from "@/domain/reading-runtime";
import { readingAiActions } from "@/services/reading-ai-runtime";
import { createLogger } from "@/platform/logger";
import { describeError } from "@/i18n";

const log = createLogger("reading-ai-action");
export function useReadingAiControls(active: boolean, selectionId?: string | null) {
  const { toast } = useToast();
  const [session, setSession] = useState(() => readingRuntime.snapshot());
  useEffect(() => (active ? readingRuntime.observe(setSession) : undefined), [active]);
  return useMemo(
    () => ({
      /** A book is open and ready to be asked about. */
      ready: session.status === "ready",
      disabled: (action: ReadingAiAction) =>
        session.status !== "ready" ||
        (action === "summarizeChapter"
          ? !session.location?.href
          : !session.selection?.text.trim() || (selectionId !== undefined && selectionId !== session.selection?.id)),
      run: async (action: ReadingAiAction, signal?: AbortSignal) => {
        if (
          action !== "summarizeChapter" &&
          selectionId !== undefined &&
          selectionId !== readingRuntime.snapshot().selection?.id
        ) {
          throw new AppError("reader/superseded", "Selection menu target changed");
        }
        return readingAiActions.run(action, undefined, signal);
      },
      report: (error: unknown) => {
        log.warn("Reading AI action failed", error);
        toast({ variant: "destructive", description: describeError(error).body });
      },
    }),
    [session, selectionId, toast],
  );
}
