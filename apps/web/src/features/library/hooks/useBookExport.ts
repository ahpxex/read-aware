import { useCallback, useRef, useState } from "react";
import { useToast } from "@read-aware/ui";
import { describeError, describeErrorCode, useTranslation } from "../../../i18n";
import { createLogger } from "../../../platform/logger";
import { canExportBookFiles, chooseExportFolder, exportBookFile, exportBookFiles } from "../../../platform/book-export";
import { summarizeBookExport } from "../lib/book-export";
import { focusBookPickerNative } from "../lib/pick-book-files";
import type { LibraryBook } from "../lib/library-types";

const log = createLogger("book-export");

/**
 * Exporting books' original files from the shelf: one book through the save
 * dialog, a selection into a folder. Reports through toasts; a partial bulk
 * export says how many books made it and why the rest did not.
 */
export function useBookExport() {
  const { toast } = useToast();
  const { t } = useTranslation("shelf");
  const tRef = useRef(t);
  tRef.current = t;
  const [exporting, setExporting] = useState(false);
  const busyRef = useRef(false);
  // The folder panel is the shared standalone macOS open panel, which a click
  // on the main window can tuck behind it. While it is open, the export button
  // brings it forward instead of looking dead.
  const choosingFolderRef = useRef(false);

  const reportFailure = useCallback(
    (error: unknown) => {
      log.error("book export failed", error);
      toast({
        variant: "destructive",
        title: tRef.current("export.failedTitle"),
        description: describeError(error, { fallback: tRef.current("export.failed") }).body,
      });
    },
    [toast],
  );

  /** Starts the save dialog for one book; the outcome is reported, never thrown. */
  const exportBook = useCallback(
    (book: LibraryBook) => {
      if (busyRef.current) return;
      busyRef.current = true;
      exportBookFile(book.id)
        .then((saved) => {
          if (!saved) return;
          toast({
            title: tRef.current("export.doneTitle"),
            description: tRef.current("export.savedOne", { title: book.title }),
          });
        })
        .catch(reportFailure)
        .finally(() => {
          busyRef.current = false;
        });
    },
    [reportFailure, toast],
  );

  /** Resolves true once the books were exported (in full or in part), false when the user cancelled or nothing could be. */
  const exportBooks = useCallback(
    async (books: readonly LibraryBook[]): Promise<boolean> => {
      if (choosingFolderRef.current) {
        void focusBookPickerNative();
        return false;
      }
      if (busyRef.current || books.length === 0) return false;
      busyRef.current = true;
      try {
        choosingFolderRef.current = true;
        const token = await chooseExportFolder(tRef.current("export.folderDialogTitle")).finally(() => {
          choosingFolderRef.current = false;
        });
        if (!token) return false;
        setExporting(true);
        const receipt = await exportBookFiles(
          books.map((book) => book.id),
          token,
        );
        if (receipt.cancelled) return false;
        const { exported, unavailable, failed } = summarizeBookExport(receipt.results);
        for (const failure of failed) log.error("book export failed", failure);
        if (unavailable === 0 && failed.length === 0) {
          toast({
            title: tRef.current("export.doneTitle"),
            description: tRef.current("export.savedMany", { count: exported }),
          });
        } else {
          // One shared reason is worth naming; mixed reasons are in the log.
          const codes = new Set(failed.map((failure) => failure.code));
          const shared = codes.size === 1 ? describeErrorCode([...codes][0]) : null;
          const reasons = [
            unavailable > 0 ? tRef.current("export.unavailableMany", { count: unavailable }) : null,
            failed.length > 0 ? tRef.current("export.failedMany", { count: failed.length }) : null,
            shared?.body ?? null,
          ].filter(Boolean);
          toast({
            variant: exported === 0 ? "destructive" : "default",
            title: tRef.current("export.partialTitle", { exported, total: books.length }),
            description: reasons.join(" "),
          });
        }
        return exported > 0;
      } catch (error) {
        reportFailure(error);
        return false;
      } finally {
        busyRef.current = false;
        setExporting(false);
      }
    },
    [reportFailure, toast],
  );

  return { available: canExportBookFiles(), exporting, exportBook, exportBooks };
}
