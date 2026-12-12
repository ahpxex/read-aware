import { AppError, ERR_LIBRARY_EXPORT_BUSY, normalizeBookExportIds, type BookExportReceipt } from "@read-aware/core";
import { i18n } from "../../../i18n";
import { canExportBookFiles } from "../../../platform/book-export";
import { exportBooksToFolder, exportOneBook } from "./book-export-flow";

/**
 * Export books' original files for a caller that reports on its own (the
 * agent): one book through the save dialog, several into a folder the user
 * picks — the same flow, and the same one-at-a-time rule, as the shelf. Shows
 * no notices; the receipt says what happened to each book.
 */
export async function exportBookOriginals(
  bookIds: readonly string[],
  signal?: AbortSignal,
): Promise<BookExportReceipt> {
  const ids = normalizeBookExportIds(bookIds);
  if (!canExportBookFiles())
    throw new AppError("ui/unavailable", "Exporting book files needs the ReadAware app, not the browser preview");
  signal?.throwIfAborted();
  let outcome;
  if (ids.length === 1) {
    outcome = await exportOneBook(ids[0]!, signal);
  } else {
    await i18n.loadNamespaces("shelf");
    outcome = await exportBooksToFolder(ids, i18n.t("export.folderDialogTitle", { ns: "shelf" }), { signal });
  }
  if (outcome.status === "busy")
    throw new AppError(ERR_LIBRARY_EXPORT_BUSY, "Another book export's dialog is open; one runs at a time");
  return outcome.status === "cancelled"
    ? { cancelled: true, results: [] }
    : { cancelled: false, results: outcome.results };
}
