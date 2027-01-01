import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
  AppError,
  normalizeBookClassification,
  validateClassificationBookId,
  type DigestFlavor,
} from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import { threadScopeKey, type ThreadScope } from "../thread-scope";
import { requestUserInteraction } from "./user-interaction";
import { textResult } from "./tool-result";
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";

export function buildBookClassificationTool(scope: ThreadScope, deps: RuntimeDeps): AgentTool {
  return {
    name: "classify_book",
    label: "Book classification",
    executionMode: "sequential",
    description:
      "Inspect or explicitly change a book's narrative/expository classification. Inspect first and pass that exact revision; every change requires user approval. Narrativity decides whether the book's digests follow people/events or concepts. Classification affects future graph/prompt assembly, does not instantly rebuild digests, cancel in-flight work or erase past answers. It is not how spoiler protection is set: when the reader wants it on or off, use set_spoiler_protection. Never reclassify to get past a spoiler fence. Book threads may only manage the current book; global threads require a discovered book ID. Conflicts require fresh inspection and renewed approval, never blind retry. Manual correction is allowed when automatic memory building is disabled.",
    parameters: obj({
      action: oneOf(["inspect", "classify"]),
      bookId: opt(str({ minLength: 1, maxLength: 256 })),
      narrativity: opt(oneOf(["narrative", "expository"])),
      expectedRevision: opt(str()),
    }),
    execute: async (toolCallId, params, signal, onUpdate) => {
      if (!params || typeof params !== "object" || Array.isArray(params))
        throw new AppError("memory/invalid-input", "Expected a classification request");
      const raw = params as {
        action: string;
        bookId?: string;
        narrativity?: DigestFlavor;
        expectedRevision?: string;
      };
      const bookId = raw.bookId ?? (scope.kind === "book" ? scope.bookId : "");
      validateClassificationBookId(bookId);
      if (scope.kind === "book" && scope.bookId !== bookId)
        throw new AppError("memory/forbidden", "Classification belongs to another book");
      if (
        !["inspect", "classify"].includes(raw.action) ||
        Object.keys(raw).some(
          (key) =>
            !["action", "bookId", ...(raw.action === "classify" ? ["narrativity", "expectedRevision"] : [])].includes(
              key,
            ),
        )
      )
        throw new AppError("memory/invalid-input", "Invalid classification action");
      const change =
        raw.action === "inspect"
          ? null
          : normalizeBookClassification({
              bookId,
              narrativity: raw.narrativity!,
              expectedRevision: raw.expectedRevision!,
            });
      const snapshot = await deps.bookClassification.inspect(bookId, signal);
      if (!snapshot) throw new AppError("reader/book-not-found", "Book not found");
      if (!change) return textResult(snapshot);
      if (snapshot.revision !== change.expectedRevision)
        throw new AppError("memory/conflict", "Inspect current classification before changing it");
      const book = await deps.library.getBook(bookId);
      if (!book) throw new AppError("reader/book-not-found", "Book not found");
      if (snapshot.narrativity === change.narrativity)
        return textResult({ changed: false, snapshot, note: "The book is already classified so." });
      const { answer, details } = await requestUserInteraction({
        deps,
        toolCallId,
        threadKey: threadScopeKey(scope),
        signal,
        onUpdate,
        request: {
          kind: "permission",
          action: change.narrativity === "narrative" ? "classify-book-narrative" : "classify-book-expository",
          subject: book.title,
        },
      });
      if (answer.cancelled || answer.optionId !== "approve") return { ...textResult({ changed: false }), details };
      return { ...textResult(await deps.bookClassification.change(change, signal)), details };
    },
  };
}
