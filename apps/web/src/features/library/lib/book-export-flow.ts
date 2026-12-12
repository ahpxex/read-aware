import { errorCode } from "@read-aware/core";
import {
  chooseExportFolder,
  exportBookFile,
  exportBookFiles,
  type BookExportResult,
} from "../../../platform/book-export";

/**
 * Exporting books' original files, one export at a time whoever asks: the
 * shelf or the agent. Two native save or folder panels open together never
 * both resolve, and a second folder pick reads as cancelled, so a request made
 * while another is in flight is refused as `busy` instead of opening a panel.
 */
export type BookExportOutcome =
  | { status: "busy" }
  /** The user closed the dialog; nothing was written. */
  | { status: "cancelled" }
  | { status: "finished"; results: BookExportResult[] };

let inFlight = false;

async function singleFlight(run: () => Promise<BookExportOutcome>): Promise<BookExportOutcome> {
  if (inFlight) return { status: "busy" };
  inFlight = true;
  try {
    return await run();
  } finally {
    inFlight = false;
  }
}

/**
 * One book through the save dialog, where the user can still rename it (so
 * its result carries no file name). A book whose file is not on this device
 * is reported as unavailable. The dialog cannot be closed from here, so
 * `signal` only stops an export that has not opened it yet.
 */
export function exportOneBook(bookId: string, signal?: AbortSignal): Promise<BookExportOutcome> {
  return singleFlight(async () => {
    signal?.throwIfAborted();
    try {
      const saved = await exportBookFile(bookId);
      return saved ? { status: "finished", results: [{ status: "exported", bookId }] } : { status: "cancelled" };
    } catch (error) {
      if (errorCode(error) === "library/content-unavailable")
        return { status: "finished", results: [{ status: "unavailable", bookId }] };
      throw error;
    }
  });
}

/**
 * Books into a folder the user picks, each reported. `onWriting` fires once
 * the folder is chosen and the copies start; `signal` still stops the export
 * between the choice and the first write.
 */
export function exportBooksToFolder(
  bookIds: readonly string[],
  folderDialogTitle: string,
  options: { signal?: AbortSignal; onWriting?: () => void } = {},
): Promise<BookExportOutcome> {
  return singleFlight(async () => {
    const { signal, onWriting } = options;
    signal?.throwIfAborted();
    const token = await chooseExportFolder(folderDialogTitle, signal);
    if (!token) return { status: "cancelled" };
    signal?.throwIfAborted();
    onWriting?.();
    const receipt = await exportBookFiles([...new Set(bookIds)], token);
    return receipt.cancelled ? { status: "cancelled" } : { status: "finished", results: receipt.results };
  });
}
