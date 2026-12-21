import { useCallback, useState } from "react";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { userDomain } from "@/domain";
import type { LibraryBook } from "@/features/library/lib/library-types";
import { createLogger } from "@/platform/logger";

const log = createLogger("reader");

/**
 * Whether the book being read is finished, and the toggle the completion
 * screen offers. The reader owns it rather than the screen, which unmounts
 * when dismissed. The toggle shows a change at once and takes it back, saying
 * why, when the store refuses it.
 */
export function useFinishedToggle(book: LibraryBook | null) {
  const { toast } = useToast();
  const { t } = useTranslation("reader");
  const [finished, setFinished] = useState(book?.readingStatus === "finished");

  const toggle = useCallback(() => {
    if (!book) return;
    const next = !finished;
    setFinished(next);
    userDomain.reading.commands.setFinished(book.id, next).catch((error: unknown) => {
      log.error("saving finished state failed", error);
      setFinished(!next);
      toast({
        variant: "destructive",
        title: t("completion.finishedSaveFailed"),
        description: describeError(error).body,
      });
    });
  }, [book, finished, t, toast]);

  return { finished, toggle };
}
