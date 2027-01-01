import type { AgentTool } from "@earendil-works/pi-agent-core";
import { type Id, AppError, MAX_BOOK_REMOVAL_BATCH, normalizeBookRemovalIds } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import { threadScopeKey, type ThreadScope } from "../thread-scope";
import { requestUserInteraction } from "./user-interaction";
import { textResult } from "./tool-result";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";

export function buildDeleteBooksTool(scope: ThreadScope, deps: RuntimeDeps): AgentTool {
  return {
    name: "delete_books",
    label: "Delete books",
    description:
      "Permanently remove books and their imported files. The host ALWAYS asks the reader once, listing every title; never ask separately, and never claim success before this returns. Use exact ids from list_books; in a book conversation only the current book can be removed, and bookIds defaults to it. The records go together or not at all. files.status=pending means a file is still on disk; the app removes it by itself later.",
    parameters: obj({
      bookIds: opt(arr(str({ minLength: 1, maxLength: 256 }), { minItems: 1, maxItems: MAX_BOOK_REMOVAL_BATCH })),
    }),
    executionMode: "sequential",
    execute: async (toolCallId, params, signal, onUpdate) => {
      signal?.throwIfAborted();
      const named = (params as { bookIds?: unknown }).bookIds;
      const ids = normalizeBookRemovalIds(named ?? (scope.kind === "book" ? [String(scope.bookId)] : []));
      if (scope.kind === "book" && ids.some((id) => id !== String(scope.bookId)))
        throw new AppError("memory/forbidden", "A book conversation removes only its own book");
      const books = new Map((await deps.library.getBooks(ids as Id[])).map((book) => [book.id, book]));
      const missing = ids.filter((id) => !books.has(id));
      if (missing.length) throw new AppError("library/book-not-found", `Unknown book IDs: ${missing.join(", ")}`);
      const titles = ids.map((id) => books.get(id)?.title ?? id);
      signal?.throwIfAborted();
      const { answer, details } = await requestUserInteraction({
        deps,
        toolCallId,
        threadKey: threadScopeKey(scope),
        request: {
          kind: "permission",
          action: titles.length === 1 ? "delete-book" : "delete-books",
          subject: titles.length === 1 ? titles[0]! : titles.map((title, i) => `${i + 1}. ${title}`).join("\n"),
        },
        signal,
        onUpdate,
      });
      signal?.throwIfAborted();
      if (answer.cancelled || answer.optionId !== "approve")
        return { ...textResult({ deleted: false, reason: "User declined." }), details };
      const receipt = await deps.library.removeBooks(ids);
      return { ...textResult({ deleted: true, titles, ...receipt }), details };
    },
  };
}
