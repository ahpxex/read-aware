import { useCallback, useEffect, useState } from "react";
import { useToast } from "@read-aware/ui";
import { userDomain } from "../../../domain";
import type { BooksEdit } from "../../../domain/library-metadata";
import { describeError, useTranslation } from "../../../i18n";
import { createLogger } from "../../../platform/logger";

const log = createLogger("shelf");

export interface BooksEditState {
  /** Every tag on the shelf, offered while adding tags. */
  tagSuggestions: string[];
  saving: boolean;
  /** Apply the edit to every book in one commit; resolves false when it failed (and said so). */
  save(edit: BooksEdit): Promise<boolean>;
}

/** The shelf's batch edit of the selected books (docs/features/book-metadata.md). */
export function useBooksEdit(bookIds: readonly string[], open: boolean): BooksEditState {
  const { t } = useTranslation("shelf");
  const { toast } = useToast();
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    userDomain.library.queries.tags
      .list()
      .then((tags) => {
        if (active) setTagSuggestions(tags.map((tag) => tag.name));
      })
      // Suggestions only help typing; tags can still be typed in full.
      .catch((error: unknown) => log.warn("Listing tags for suggestions failed", error));
    return () => {
      active = false;
    };
  }, [open]);

  const save = useCallback(
    async (edit: BooksEdit) => {
      setSaving(true);
      try {
        await userDomain.library.commands.books.editMany([...bookIds], edit);
        return true;
      } catch (error) {
        log.error("Editing several books failed", error);
        toast({ variant: "destructive", title: t("batchEdit.failed"), description: describeError(error).body });
        return false;
      } finally {
        setSaving(false);
      }
    },
    [bookIds, t, toast],
  );

  return { tagSuggestions, saving, save };
}
