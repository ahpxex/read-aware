import type { AgentTool } from "@earendil-works/pi-agent-core";
import { bool, obj, opt } from "@earendil-works/pi-schema";
import type { RuntimeDeps } from "../ports";
import { textResult } from "./tool-result";

/**
 * Everything the app holds, in one file the reader keeps. Where it goes is the
 * reader's choice in the native dialog, which is also their consent. The
 * archive goes to disk, never through the model.
 */
export function buildExportDataTool(deps: RuntimeDeps): AgentTool {
  return {
    name: "export_data",
    label: "Export all data",
    description:
      "Export everything in ReadAware as one ZIP of plain JSON and the original book files: books with their details and progress, collections, highlights, notes, bookmarks, reading time, conversations, memories, profile, chapter summaries, settings and plugin data. Use it when the reader wants all their data, wants to move it elsewhere, or wants to work on it with other tools. bookFiles:false leaves out the book files and covers, which makes a far smaller archive. A native save dialog opens and the reader chooses the place, so never mention a path. Returns {cancelled:true}, or the file name, its size and how many of each thing it holds; missingBookFiles are books whose file is not on this device. Passwords and keys are never in it. It cannot be imported back: for a copy to restore from, the reader makes a backup in Settings. For a few books use export_book_files, for a text you wrote export_text_file.",
    parameters: obj({ bookFiles: opt(bool({ description: "Default true" })) }),
    executionMode: "sequential",
    execute: async (_id, params, signal) => {
      signal?.throwIfAborted();
      const { bookFiles } = params as { bookFiles?: boolean };
      return textResult(await deps.exportData({ bookFiles: bookFiles ?? true }, signal));
    },
  };
}
