import { invoke } from "./ipc";
import { isAndroid, isTauri } from "./environment";

/**
 * Exporting library books' original files through the native shell
 * (`library_export.rs`). The webview names books, never a path: every
 * destination is a single-use grant the shell issues for what the user chose
 * in a native dialog. The shell names the copies "Title - Author.ext" and
 * never replaces a file already at the destination.
 */

/** What happened to one book of a bulk export. */
export type BookExportResult =
  /** `fileName` is absent when the user named the file in a save dialog. */
  | { status: "exported"; bookId: string; fileName?: string }
  | { status: "unavailable"; bookId: string }
  | { status: "failed"; bookId: string; code: string; message: string };

export type BulkBookExport = {
  /** The user backed out of the last platform step (iOS); nothing was written. */
  cancelled: boolean;
  results: BookExportResult[];
};

/** Exports need the native shell: the browser preview has no library files. */
export function canExportBookFiles(): boolean {
  return isTauri();
}

/**
 * Save one book's original file where the user picks in the save dialog.
 * Resolves false when they cancel; rejects with `library/content-unavailable`
 * when the book's file is not on this device.
 */
export function exportBookFile(bookId: string): Promise<boolean> {
  return invoke<boolean>("library_export_book", { bookId });
}

/** Poll cadence and ceiling for Android's folder picker, as for folder imports. */
const PICK_POLL_INTERVAL_MS = 300;
const PICK_POLL_TIMEOUT_MS = 10 * 60 * 1000;
let pickGeneration = 0;

type ParkedFolderPick = { generation: number; status: string; token?: string; error?: string };

/**
 * Android: the system folder picker reports through the activity, so its
 * outcome is parked natively and collected by polling — the reliable
 * request/response channel the book and folder-import pickers use.
 */
async function chooseFolderAndroid(signal?: AbortSignal): Promise<string | null> {
  const generation = ++pickGeneration;
  await invoke("export_folder_pick_start", { generation });
  const deadline = performance.now() + PICK_POLL_TIMEOUT_MS;
  while (performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, PICK_POLL_INTERVAL_MS));
    signal?.throwIfAborted();
    const parked = await invoke<ParkedFolderPick | null>("export_folder_pick_poll");
    if (!parked || parked.generation !== generation) continue;
    if (parked.status === "cancelled") return null;
    if (parked.status === "picked" && parked.token) return parked.token;
    // Like the folder-import picker: a native failure is logged and shown as
    // the generic export failure; it has no user-actionable code.
    throw new Error(`Native export folder pick failed: ${parked.error ?? parked.status}`);
  }
  return null;
}

/**
 * Let the user choose the folder a bulk export writes into: a single-use
 * grant for {@link exportBookFiles}, or null when they cancel. On iOS the
 * folder is chosen in the export picker once the files are ready, so this
 * resolves at once.
 */
export function chooseExportFolder(title: string, signal?: AbortSignal): Promise<string | null> {
  if (isAndroid()) return chooseFolderAndroid(signal);
  return invoke<string | null>("export_choose_folder", { title });
}

/** Export each book's original file into the folder `token` grants. Every book is attempted and reported. */
export function exportBookFiles(bookIds: readonly string[], token: string): Promise<BulkBookExport> {
  return invoke<BulkBookExport>("library_export_books", { bookIds: [...bookIds], token });
}
