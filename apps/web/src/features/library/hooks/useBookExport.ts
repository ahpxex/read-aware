import { useCallback, useRef, useState } from "react";
import { useToast } from "@read-aware/ui";
import { describeError, describeErrorCode, useTranslation } from "../../../i18n";
import { createLogger } from "../../../platform/logger";
import { canExportBookFiles } from "../../../platform/book-export";
import { summarizeBookExport } from "../lib/book-export";
import { exportBooksToFolder, exportOneBook } from "../lib/book-export-flow";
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
      exportOneBook(book.id)
        .then((outcome) => {
          // Another export's panel is open — on macOS the folder panel can sit
          // behind the main window — so bring it forward instead of looking dead.
          if (outcome.status === "busy") return void focusBookPickerNative();
          if (outcome.status === "cancelled") return;
          if (outcome.results[0]?.status === "exported") {
            toast({
              title: tRef.current("export.doneTitle"),
              description: tRef.current("export.savedOne", { title: book.title }),
            });
            return;
          }
          toast({
            variant: "destructive",
            title: tRef.current("export.failedTitle"),
            description: describeErrorCode("library/content-unavailable")?.body ?? tRef.current("export.failed"),
          });
        })
        .catch(reportFailure);
    },
    [reportFailure, toast],
  );

  /** Resolves true once the books were exported (in full or in part), false when the user cancelled or nothing could be. */
  const exportBooks = useCallback(
    async (books: readonly LibraryBook[]): Promise<boolean> => {
      if (books.length === 0) return false;
      try {
        const outcome = await exportBooksToFolder(
          books.map((book) => book.id),
          tRef.current("export.folderDialogTitle"),
          { onWriting: () => setExporting(true) },
        );
        if (outcome.status === "busy") {
          void focusBookPickerNative();
          return false;
        }
        if (outcome.status === "cancelled") return false;
        const { exported, unavailable, failed } = summarizeBookExport(outcome.results);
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
        setExporting(false);
      }
    },
    [reportFailure, toast],
  );

  return { available: canExportBookFiles(), exporting, exportBook, exportBooks };
}
