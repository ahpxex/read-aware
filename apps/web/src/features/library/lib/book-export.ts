import type { BookExportResult } from "../../../platform/book-export";
import type { LibraryBook } from "./library-types";

/** Counts of a bulk export's outcomes, for its notice. */
export function summarizeBookExport(results: readonly BookExportResult[]) {
  let exported = 0;
  let unavailable = 0;
  const failed: Extract<BookExportResult, { status: "failed" }>[] = [];
  for (const result of results) {
    if (result.status === "exported") exported += 1;
    else if (result.status === "unavailable") unavailable += 1;
    else failed.push(result);
  }
  return { exported, unavailable, failed };
}

/** Whether a book has an original file here to export: not a virtual book, not a synced-in shelf entry without its bytes. */
export function canExportBook(book: LibraryBook): boolean {
  return book.fileLocal;
}
