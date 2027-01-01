import type { AgentTool } from "@earendil-works/pi-agent-core";
import { AppError, clipText, type DuplicateBookQuery } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import { threadScopeKey, type ThreadScope } from "../thread-scope";
import { requestUserInteraction } from "./user-interaction";
import { textResult } from "./tool-result";
import { int, obj, opt, str } from "@earendil-works/pi-schema";

export function buildBookMergeTools(scope: ThreadScope, deps: RuntimeDeps): AgentTool[] {
  if (scope.kind !== "global") return [];
  return [
    {
      name: "list_duplicate_books",
      label: "Find duplicate books",
      description:
        "List groups with identical source-file hashes, not similar titles or editions. The deterministic keeper is oldest createdAt then smallest ID. This is a live offset page; reload after changes. No records change.",
      parameters: obj({
        offset: opt(int({ minimum: 0, maximum: 1000000 })),
        limit: opt(int({ minimum: 1, maximum: 50 })),
      }),
      execute: async (_id, params, signal) =>
        textResult(await deps.library.listDuplicates(params as DuplicateBookQuery, signal)),
    },
    {
      name: "merge_duplicate_books",
      label: "Merge duplicate books",
      executionMode: "sequential",
      description:
        "Merge one group of identical book files from list_duplicate_books, named by any of its books. The host shows the reader the book that stays and every copy that goes, and merges only what they approved. The keeper's own metadata wins; annotations, reading time and progress, stars and digests fold into it; chat transcripts are not combined. There is no undo and no choice of keeper. Returns {committed:false} when the reader declines, otherwise the kept book and the ids that now lead to it.",
      parameters: obj({ bookId: str({ minLength: 1, maxLength: 256 }) }),
      execute: async (toolCallId, params, signal, onUpdate) => {
        const { bookId } = params as { bookId: string };
        const preview = await deps.library.previewMerge(bookId, signal);
        if (!preview) throw new AppError("library/book-not-found", "This book has no identical copies");
        const title = (book: { title: string }) => clipText(book.title, 160);
        const subject = `${title(preview.keep)}\n←\n${preview.merged.map(title).join("\n")}`;
        const { answer, details } = await requestUserInteraction({
          deps,
          toolCallId,
          threadKey: threadScopeKey(scope),
          signal,
          onUpdate,
          request: { kind: "permission", action: "merge-books", subject },
        });
        if (answer.cancelled || answer.optionId !== "approve") return { ...textResult({ committed: false }), details };
        // The group the reader approved, or nothing: the host refuses a revision that has changed since.
        const result = await deps.library.mergeDuplicates({ bookId, expectedRevision: preview.revision }, signal);
        return {
          ...textResult({
            ...result,
            redirects: result.redirects.slice(0, 50),
            totalRedirects: result.redirects.length,
          }),
          details,
        };
      },
    },
  ];
}
