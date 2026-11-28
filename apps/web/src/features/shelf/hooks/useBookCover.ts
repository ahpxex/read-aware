import { useCallback, useState } from "react";
import { useToast } from "@read-aware/ui";
import { userDomain } from "../../../domain";
import { describeError, useTranslation } from "../../../i18n";
import { isTauri } from "../../../platform/environment";
import { createLogger } from "../../../platform/logger";
import { pickResourceFiles } from "../../../platform/pick-resource-files";
import type { LibraryBook } from "../../library";

const log = createLogger("shelf");

/** Images the picker offers; the native side decides by the bytes, not the name. */
export const COVER_IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "gif", "bmp"];

export interface BookCoverControls {
  /** Whether the reader chose this book's cover (so it can go back to the automatic one). */
  chosen: boolean;
  busy: boolean;
  /** Pick an image and make it the cover; cancelling the picker changes nothing. */
  choose(): void;
  reset(): void;
}

/** The reader's own cover for a book in its details (docs/features/book-metadata.md, 封面). */
export function useBookCover(book: Pick<LibraryBook, "id" | "shownCover">): BookCoverControls | null {
  const { t } = useTranslation("shelf");
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  const run = useCallback(
    async (failure: string, write: () => Promise<boolean | void>) => {
      setBusy(true);
      try {
        await write();
      } catch (error) {
        log.error(failure, error);
        toast({ variant: "destructive", title: failure, description: describeError(error).body });
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );

  const choose = useCallback(() => {
    void run(t("cover.chooseFailed"), async () => {
      const [picked] = await pickResourceFiles({ extensions: COVER_IMAGE_EXTENSIONS });
      if (!picked) return false;
      await userDomain.library.commands.books.chooseCover(book.id, picked);
      return true;
    });
  }, [book.id, run, t]);

  const reset = useCallback(() => {
    void run(t("cover.resetFailed"), () => userDomain.library.commands.books.resetCover(book.id));
  }, [book.id, run, t]);

  // The browser shell has no store to keep a cover in.
  if (!isTauri()) return null;
  return { chosen: book.shownCover?.source === "user", busy, choose, reset };
}
