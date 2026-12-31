import { useCallback, useMemo } from "react";
import { bookmarkLocation, type Bookmark } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { useUndoNotice } from "@/hooks/useUndoNotice";
import { describeError, useTranslation } from "@/i18n";
import { createBookmark, removeBookmark, renameBookmark } from "@/domain/bookmarks";
import { createLogger } from "@/platform/logger";
import { bookmarkReadingPosition, goToReadingTarget } from "../lib/reader-bookmarks";

const log = createLogger("reader-bookmarks");

/**
 * Bookmark commands with the reader's feedback: a toast for every outcome.
 * `chapterLabel` titles a contents entry, which names a new bookmark. While
 * `paused` (the book was removed and not kept, see useBookRemoval) a new
 * bookmark waits, and asking for one says why.
 */
export function useReaderBookmarkActions(chapterLabel?: (href: string) => string | undefined, paused = false) {
  const { toast } = useToast();
  const { t } = useTranslation("reader");
  const offerUndo = useUndoNotice();
  const fail = useCallback(
    (message: string, error: unknown) => {
      log.error(message, error);
      toast({ variant: "destructive", description: describeError(error).body });
    },
    [toast],
  );
  const add = useCallback(async () => {
    if (paused) {
      toast({ description: t("bookRemoved.marksPaused") });
      return;
    }
    try {
      await bookmarkReadingPosition(chapterLabel);
      toast({ description: t("bookmarkAdded") });
    } catch (error) {
      fail("adding a bookmark failed", error);
    }
  }, [chapterLabel, fail, paused, t, toast]);
  /** Resolves true once the store has the new name. */
  const rename = useCallback(
    async (bookmark: Bookmark, name: string) => {
      try {
        await renameBookmark(bookmark, name, "user");
        return true;
      } catch (error) {
        fail("renaming a bookmark failed", error);
        return false;
      }
    },
    [fail],
  );
  const remove = useCallback(
    async (bookmark: Bookmark) => {
      try {
        await removeBookmark(bookmark, "user");
        const { id, createdAt, bookId, name, kind, target, chapterHref } = bookmark;
        offerUndo({
          title: t("bookmarkRemoved"),
          quote: name,
          undo: () => createBookmark({ bookId, name, kind, target, chapterHref }, { id, createdAt, origin: "user" }),
        });
      } catch (error) {
        fail("removing a bookmark failed", error);
      }
    },
    [fail, offerUndo, t],
  );
  /** Resolves true once the reader has moved. */
  const open = useCallback(
    async (bookmark: Bookmark) => {
      try {
        await goToReadingTarget(bookmarkLocation(bookmark));
        return true;
      } catch (error) {
        fail("opening a bookmark failed", error);
        return false;
      }
    },
    [fail],
  );
  return useMemo(() => ({ add, rename, remove, open }), [add, rename, remove, open]);
}
