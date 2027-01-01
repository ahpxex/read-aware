import { BOOK_IMPORT_FORMATS, type BookFormat, type BookFormatCapability } from "@read-aware/core";
import type { BookFile } from "@foliate/book";
import { settleFormat, sniffBookFormat } from "./book-format-sniff";

/** What the library can import. A caller's changes to the answer stay with the caller. */
export async function listBookFormats(): Promise<BookFormatCapability[]> {
  return BOOK_IMPORT_FORMATS.map((entry) => ({
    ...entry,
    extensions: [...entry.extensions],
    mimeTypes: [...entry.mimeTypes],
  }));
}

/** Format from the file name / MIME type alone; null when neither says. */
export function formatFromName(name: string, type = ""): BookFormat | null {
  const lower = name.toLowerCase();
  return (
    BOOK_IMPORT_FORMATS.find(
      (entry) =>
        entry.extensions.some((extension) => lower.endsWith("." + extension)) || entry.mimeTypes.includes(type),
    )?.format ?? null
  );
}

/** A file's format, by its name and by its bytes; null when neither says. */
export async function bookFileFormat(file: BookFile): Promise<BookFormat | null> {
  return settleFormat(formatFromName(file.name ?? "", file.type), await sniffBookFormat(file));
}
