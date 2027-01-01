import { BOOK_IMPORT_FORMATS, type BookFormatCapability } from "@read-aware/core";

/** What the library can import. A caller's changes to the answer stay with the caller. */
export async function listBookFormats(): Promise<BookFormatCapability[]> {
  return BOOK_IMPORT_FORMATS.map((entry) => ({
    ...entry,
    extensions: [...entry.extensions],
    mimeTypes: [...entry.mimeTypes],
  }));
}
