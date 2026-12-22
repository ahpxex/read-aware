import { useCallback } from "react";
import { useSetAtom } from "jotai";
import { useToast } from "@read-aware/ui";
import { userDomain } from "@/domain";
import { describeError, useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";
import type { QuestionThread } from "@/features/annotations";
import { createReaderPanelIntent, readerPanelIntentAtom } from "@/features/reader";
import { useQuestionThreads, type QuestionThreads, type QuestionThreadsScope } from "./useQuestionThreads";

const log = createLogger("question-threads");

export type QuestionNotes = QuestionThreads & {
  /** Open the book where the questions were asked. */
  open: (thread: QuestionThread) => void;
};

/**
 * The questions asked about a book (or every book) as a notes page outside the
 * reader lists them, and opening one: a passage's questions open the book at
 * the passage, whose dashed line holds them; a chapter's open the book at the
 * chapter with its conversation beside it, where they were asked.
 * `beforeOpen` runs first, for a host that closes as the reader opens.
 */
export function useQuestionNotes(scope: QuestionThreadsScope | null, beforeOpen?: () => void): QuestionNotes {
  const { t } = useTranslation("ai");
  const { toast } = useToast();
  const threads = useQuestionThreads(scope);
  const requestPanel = useSetAtom(readerPanelIntentAtom);

  const open = useCallback(
    (thread: QuestionThread) => {
      beforeOpen?.();
      const { bookId } = thread;
      const target = thread.cfiRange
        ? { bookId, cfi: thread.cfiRange }
        : thread.chapterHref
          ? { bookId, href: thread.chapterHref }
          : { bookId };
      userDomain.reading.commands.goTo(target).then(
        () => {
          // The reader takes the request once the book's panels attach.
          if (!thread.cfiRange) requestPanel(createReaderPanelIntent(bookId, "chat"));
        },
        (error: unknown) => {
          log.error("opening a book at its questions failed", error);
          toast({ variant: "destructive", title: t("note.openThreadFailed"), description: describeError(error).body });
        },
      );
    },
    [beforeOpen, requestPanel, t, toast],
  );

  return { ...threads, open };
}
