import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  normalizeClipboardText,
  normalizeHostExport,
  normalizePluginDirectoryQuery,
  type HostExportFile,
  type PluginDirectoryQuery,
} from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import { textResult } from "./tool-result";
import { int, obj, opt, str } from "@earendil-works/pi-schema";

export function buildHostIOTools(deps: RuntimeDeps): AgentTool[] {
  return [
    {
      name: "list_installed_plugins",
      label: "Installed plugins",
      description:
        "Read a bounded public directory of installed plugins: ID, name, version, bundled/configured enabled state and activation failure flag. No secrets, settings, paths or raw errors. Enabled is configuration, not a health guarantee. Pages use offsets; restart pagination after installation or removal. Does not install, enable or invoke another plugin.",
      parameters: obj({
        search: opt(str({ maxLength: 200 })),
        offset: opt(int({ minimum: 0 })),
        limit: opt(int({ minimum: 1, maximum: 100 })),
      }),
      execute: async (_id, params, signal) => {
        signal?.throwIfAborted();
        const result = await deps.hostIO.listPlugins(normalizePluginDirectoryQuery(params as PluginDirectoryQuery));
        signal?.throwIfAborted();
        return textResult(result);
      },
    },
    {
      name: "copy_to_clipboard",
      label: "Copy text",
      description:
        "Replace the system clipboard with the supplied text only when the user explicitly asks to copy it. Never reads the clipboard. Returns completion without repeating the text. Cancellation cannot undo an already dispatched clipboard write.",
      parameters: obj({ text: str({ maxLength: 1_000_000 }) }),
      executionMode: "sequential",
      execute: async (_id, params, signal) => {
        const text = normalizeClipboardText((params as { text: unknown })?.text);
        signal?.throwIfAborted();
        await deps.hostIO.writeClipboard(text, signal);
        return textResult({ copied: true });
      },
    },
    {
      name: "export_text_file",
      label: "Export text file",
      description:
        "Export supplied text through the host's native save dialog in response to the user's export request. The user chooses the destination; filename is only a suggested basename, never a filesystem path grant. A cancelled dialog returns saved:false. Does not export raw database data, read any file or export books' files (that is export_book_files). Cancellation before the chosen file write prevents it; committed writes are not rolled back.",
      parameters: obj({
        filename: str({ minLength: 1, maxLength: 256 }),
        content: str({ maxLength: 1_000_000 }),
        mimeType: opt(str({ maxLength: 256 })),
      }),
      executionMode: "sequential",
      execute: async (_id, params, signal) => {
        const file = normalizeHostExport(params as HostExportFile);
        signal?.throwIfAborted();
        return textResult({ saved: await deps.hostIO.exportFile(file, signal) });
      },
    },
  ];
}
