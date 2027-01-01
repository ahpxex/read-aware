import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { RuntimeDeps } from "../ports";
import type { ThreadScope } from "../thread-scope";
import { normalizeBookIdParam, resolveBookId } from "./current-book";
import { textResult } from "./tool-result";
import { bool, obj, opt, str } from "@earendil-works/pi-schema";

/**
 * Asking for a book's text. How the extraction is queued, paused or resumed is
 * the host's business; the model asks for the text and reads its state.
 */
export function buildPrepareBookTextTool(scope: ThreadScope, deps: RuntimeDeps): AgentTool[] {
  const tasks = deps.bookText.preparation;
  if (!tasks) return [];
  return [
    {
      name: "prepare_book_text",
      label: "Prepare book text",
      description:
        "Start reading a book's text into the local index, when get_book_text_status shows it is missing, partial or failed, or when the reader asks for a fresh index (rebuild=true, which discards the old one). It runs in the background: the receipt is not completed text. Tell the reader it has started and read get_book_text_status later instead of polling in this turn. It may download a missing file; it never performs OCR. bookId defaults to the current book.",
      parameters: obj({ bookId: opt(str()), rebuild: opt(bool()) }),
      execute: async (_id, params) => {
        const { bookId, rebuild } = params as { bookId?: string; rebuild?: boolean };
        const task = await tasks.start(resolveBookId(scope, normalizeBookIdParam(bookId)), { rebuild });
        return textResult({ bookId: task.bookId, status: task.status, mode: task.mode, errorCode: task.errorCode });
      },
    },
  ];
}
