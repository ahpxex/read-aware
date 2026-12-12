import { AppError, ERR_LIBRARY_INVALID_EXPORT } from "./errors";

/** Books one export may name. */
export const MAX_BOOK_EXPORT_BATCH = 1_000;

/** What happened to one book's original file in an export. */
export type BookExportResult =
  /** `fileName` is absent when the user named the file in a save dialog. */
  | { status: "exported"; bookId: string; fileName?: string }
  /** The book's file is not on this device (a synced-in entry, or a virtual book). */
  | { status: "unavailable"; bookId: string }
  | { status: "failed"; bookId: string; code: string; message: string };

/**
 * An export of books' original files to where the user chose in a native
 * dialog. It names files, never paths: the destination is the user's choice.
 */
export type BookExportReceipt = {
  /** The user closed the dialog; nothing was written. */
  cancelled: boolean;
  results: BookExportResult[];
};

export function normalizeBookExportIds(input: unknown): string[] {
  if (
    !Array.isArray(input) ||
    input.length < 1 ||
    input.length > MAX_BOOK_EXPORT_BATCH ||
    Array.from(input).some((id) => typeof id !== "string" || !id.trim() || id.length > 256)
  ) {
    throw new AppError(
      ERR_LIBRARY_INVALID_EXPORT,
      `Expected 1-${MAX_BOOK_EXPORT_BATCH} non-empty book IDs of at most 256 characters`,
    );
  }
  return [...new Set(input as string[])];
}
