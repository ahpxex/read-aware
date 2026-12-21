import { useCallback, useRef, useState } from "react";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { userDomain } from "@/domain";
import type { LibraryBook } from "@/features/library/lib/library-types";
import { createLogger } from "@/platform/logger";

const log = createLogger("reader");

/** One reading's finished changes: how many are on their way, and the newest the store kept. */
type Writes = { sessionId: string; pending: number; issued: number; kept: { id: number; finished: boolean } };

/**
 * Whether the book being read is finished, as this reading has it, and the
 * toggle the completion screen offers. The reader owns it rather than the
 * screen, which unmounts when dismissed: each reading session starts from the
 * book's record (`readingStatus`) and keeps what the reader declared since,
 * whichever book the reader held before.
 *
 * The toggle shows a change at once. While changes are on their way the
 * newest shows; once none is, the newest the store kept does, so refusals —
 * however they interleave — leave the toggle where the store is. Each refusal
 * is reported.
 */
export function useFinishedToggle(book: LibraryBook | null, sessionId: string | null) {
  const { toast } = useToast();
  const { t } = useTranslation("reader");
  const [declared, setDeclared] = useState<{ sessionId: string; finished: boolean } | null>(null);
  const finished =
    declared !== null && declared.sessionId === sessionId ? declared.finished : book?.readingStatus === "finished";
  const writes = useRef<Writes | null>(null);

  const toggle = useCallback(() => {
    if (!book || !sessionId) return;
    const next = !finished;
    if (writes.current?.sessionId !== sessionId)
      writes.current = { sessionId, pending: 0, issued: 0, kept: { id: 0, finished } };
    const state = writes.current;
    const id = ++state.issued;
    state.pending++;
    setDeclared({ sessionId, finished: next });
    const settle = () => {
      state.pending--;
      if (state.pending === 0 && writes.current === state) setDeclared({ sessionId, finished: state.kept.finished });
    };
    userDomain.reading.commands.setFinished(book.id, next).then(
      () => {
        if (id > state.kept.id) state.kept = { id, finished: next };
        settle();
      },
      (error: unknown) => {
        log.error("saving finished state failed", error);
        toast({
          variant: "destructive",
          title: t("completion.finishedSaveFailed"),
          description: describeError(error).body,
        });
        settle();
      },
    );
  }, [book, finished, sessionId, t, toast]);

  return { finished, toggle };
}
