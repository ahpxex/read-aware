import type { DataExportOptions, DataExportReceipt } from "@read-aware/core";
import { invoke } from "./ipc";

/**
 * Everything the app holds, as one archive of plain JSON and original book
 * files (`data_export.rs`), saved where the user picks in the native save
 * dialog. The archive is written by the shell and never passes the webview.
 */
export async function exportAllData(options: DataExportOptions, signal?: AbortSignal): Promise<DataExportReceipt> {
  signal?.throwIfAborted();
  return invoke<DataExportReceipt>("data_export", { bookFiles: options.bookFiles });
}
