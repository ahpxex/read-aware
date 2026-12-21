import { useCallback, useEffect, useState } from "react";
import type { BookRemoval } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { getBookRemoval, keepRemovedBook } from "@/domain/book-restore";
import { observeLibraryInvalidation } from "@/domain/projection-invalidation";
import { describeError, useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";

const log = createLogger("reader");

/**
 * The open book's removal, while it is removed: a sync can bring another
 * device's removal of the book being read. The reader goes on showing it
 * (its file stays here until the next start releases it); what the reader
 * writes into it waits on `keep`, which brings the book back on every device
 * with everything it held. Closing without keeping leaves it gone.
 *
 * Read again whenever the library changes, while the book is being read
 * (`reading`); a reader standing by with a book asks nothing.
 */
export function useBookRemoval(
  bookId: string,
  reading: boolean,
): {
  removal: BookRemoval | null;
  keeping: boolean;
  /** Why keeping failed, when trying again cannot help: the notice says so instead of offering it again. */
  keepFailure: string | null;
  keep: () => Promise<void>;
} {
  const { toast } = useToast();
  const { t } = useTranslation("reader");
  const [known, setKnown] = useState<{ bookId: string; removal: BookRemoval | null } | null>(null);
  const [keeping, setKeeping] = useState(false);
  const [failed, setFailed] = useState<{ bookId: string; message: string } | null>(null);

  useEffect(() => {
    if (!reading) return;
    const lifetime = new AbortController();
    const stop = observeLibraryInvalidation(async () => {
      let removal: BookRemoval | null;
      try {
        removal = await getBookRemoval(bookId);
      } catch (error) {
        // What it was stays: a removal stays known until a read says the book
        // is back, and a book in the library until one says it is gone.
        log.warn("could not read whether the open book was removed", error);
        return;
      }
      if (!lifetime.signal.aborted) setKnown({ bookId, removal });
    }, lifetime.signal);
    return () => {
      lifetime.abort();
      stop();
    };
  }, [bookId, reading]);

  const removal = reading && known?.bookId === bookId ? known.removal : null;

  const keep = useCallback(async () => {
    setKeeping(true);
    try {
      await keepRemovedBook(bookId, "user");
      // The library reloads on the change, and the read above follows it.
      setKnown({ bookId, removal: null });
      toast({ description: t("bookRemoved.kept") });
    } catch (error) {
      log.error("keeping a removed book failed", error);
      const failure = describeError(error);
      // Pressing Keep again is the retry: the notice offers it only when one can help.
      if (failure.retryable)
        toast({ variant: "destructive", title: t("bookRemoved.keepFailed"), description: failure.body });
      else setFailed({ bookId, message: failure.body });
    } finally {
      setKeeping(false);
    }
  }, [bookId, t, toast]);

  const keepFailure = removal && failed?.bookId === bookId ? failed.message : null;
  return { removal, keeping, keepFailure, keep };
}
