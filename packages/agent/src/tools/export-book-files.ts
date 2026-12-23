import type { AgentTool } from "@earendil-works/pi-agent-core";
import { AppError, MAX_BOOK_EXPORT_BATCH, normalizeBookExportIds, type Id } from "@read-aware/core";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";
import type { RuntimeDeps } from "../ports";
import type { ThreadScope } from "../thread-scope";
import { textResult } from "./tool-result";

/**
 * Export books' original files (the imported EPUB, PDF… as they are) to where
 * the user chooses. The native dialog is the user's consent, as with
 * export_text_file: the agent names books, never a destination.
 */
export function buildExportBookFilesTool(scope: ThreadScope, deps: RuntimeDeps): AgentTool {
  return {
    name: "export_book_files",
    label: "Export book files",
    description:
      'Export books\' original files (the imported EPUB, PDF, MOBI… byte for byte) when the user asks to export, save or copy their books out of ReadAware. One book opens the native save dialog named "Title - Author.ext"; several open a folder picker and are written into the chosen folder. The user chooses the destination, so never claim or mention a path. Existing files are never replaced: a taken name gets " (2)". Returns {cancelled, exported, unavailable, failed, results} with each book\'s title and status. cancelled=true means the user closed the dialog and nothing was written. status=unavailable means the file is not on this device (a synced-in shelf entry): say so, and use check_book_files to tell whether it can still be fetched. Fails with library/export-busy while another export\'s dialog is open. In a book thread only the current book can be exported, and bookIds defaults to it. This exports book files only; for notes or other text use export_text_file. Prefer it over acquire_resource(request.operation=book) + manage_resource(request.operation=save) for exporting books. Cancelling cannot close an open dialog.',
    parameters: obj({
      bookIds: opt(
        arr(str({ minLength: 1, maxLength: 256 }), {
          minItems: 1,
          maxItems: MAX_BOOK_EXPORT_BATCH,
          description: "Exact IDs from list_books; omit in a book thread for the current book",
        }),
      ),
    }),
    executionMode: "sequential",
    execute: async (_id, params, signal) => {
      signal?.throwIfAborted();
      const raw = (params as { bookIds?: unknown }).bookIds;
      if (raw === undefined && scope.kind !== "book")
        throw new AppError("library/invalid-export", "bookIds is required in the global thread");
      const ids = normalizeBookExportIds(raw ?? [scope.kind === "book" ? String(scope.bookId) : ""]);
      // A book thread acts on its own book only, as open_book_resource does.
      if (scope.kind === "book" && ids.some((id) => id !== String(scope.bookId)))
        throw new AppError("memory/forbidden", "A book thread exports only its own book");
      const titles = new Map((await deps.library.getBooks(ids as Id[])).map((book) => [String(book.id), book.title]));
      const missing = ids.filter((id) => !titles.has(id));
      if (missing.length) throw new AppError("library/book-not-found", `Unknown book IDs: ${missing.join(", ")}`);
      signal?.throwIfAborted();

      const receipt = await deps.library.exportBookFiles(ids, signal);
      const count = (status: string) => receipt.results.filter((result) => result.status === status).length;
      return textResult({
        cancelled: receipt.cancelled,
        exported: count("exported"),
        unavailable: count("unavailable"),
        failed: count("failed"),
        results: receipt.results.map((result) => ({ ...result, title: titles.get(result.bookId) ?? result.bookId })),
      });
    },
  };
}
