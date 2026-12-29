import { useCallback, useState } from "react";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { userDomain } from "@/domain";
import type { LibraryBook } from "@/features/library";
import { createLogger } from "@/platform/logger";

const log = createLogger("reader");

/**
 * Whether the open book is finished, and the reader's own word on it.
 *
 * The book's record says it. What the reader declares shows at once and until
 * the last such change is settled; the record has it by then, or still has
 * what it had before a change the store refused, which is reported.
 */
export function useFinished(book: LibraryBook | null) {
  const { toast } = useToast();
  const { t } = useTranslation("reader");
  const [declared, setDeclared] = useState<{ bookId: string; finished: boolean; writes: number } | null>(null);
  const bookId = book?.id;

  const declare = useCallback(
    (finished: boolean) => {
      if (!bookId) return;
      setDeclared((before) => ({
        bookId,
        finished,
        writes: before?.bookId === bookId ? before.writes + 1 : 1,
      }));
      userDomain.reading.commands
        .setFinished(bookId, finished)
        .catch((error: unknown) => {
          log.error("saving finished state failed", error);
          toast({
            variant: "destructive",
            title: t("bookEnd.finishedSaveFailed"),
            description: describeError(error).body,
          });
        })
        .finally(() =>
          setDeclared((before) => {
            if (before?.bookId !== bookId) return before;
            return before.writes > 1 ? { ...before, writes: before.writes - 1 } : null;
          }),
        );
    },
    [bookId, t, toast],
  );

  const finished = declared && declared.bookId === bookId ? declared.finished : book?.readingStatus === "finished";
  return { finished, declare };
}
