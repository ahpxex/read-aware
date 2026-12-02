/**
 * The narrative reading fence, in one place. The host computes the fence for
 * each turn (thread.ts); every book-content tool asks `readingFence` whether a
 * call is bounded, and only the reader can open it: for one reply by approving
 * the card `request_spoiler_access` raises, or for good by turning the book's
 * protection off through `set_spoiler_protection`, which also confirms on a
 * card. A tool argument never carries permission.
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { bool, obj, str } from "@earendil-works/pi-schema";
import { AppError } from "@read-aware/core";
import { chapterMemoryPolicy, needsSpoilerProtection } from "../memory/book-memory-policy";
import type { RuntimeDeps } from "../ports";
import { threadScopeKey, type ThreadScope } from "../thread-scope";
import { textResult } from "./tool-result";
import type { AgentTurnState, SpoilerFence } from "./turn-state";
import { requestUserInteraction } from "./user-interaction";

export const SPOILER_ACCESS_TOOL = "request_spoiler_access";
export const SPOILER_PROTECTION_TOOL = "set_spoiler_protection";

/** How a refused call explains the boundary; every fenced tool says the same thing. */
export const BEYOND_READER_POSITION = `beyond the reader's position in this narrative book. If the reader is asking about later content, call ${SPOILER_ACCESS_TOOL} and retry once they approve; otherwise stay within the boundary.`;

/**
 * The fence a call on `bookId` must respect, or none: another book, a book
 * without plot protection, and a turn whose reader approved spoilers all read
 * freely.
 */
export function readingFence(
  scope: ThreadScope,
  turnState: AgentTurnState | undefined,
  bookId: string | undefined,
): SpoilerFence | undefined {
  if (scope.kind !== "book" || bookId !== scope.bookId || !turnState || turnState.spoilersAllowed) return undefined;
  return turnState.spoilerFence;
}

/** Whether the reader opened this turn to content past their position in `bookId`. */
export function spoilersAllowed(
  scope: ThreadScope,
  turnState: AgentTurnState | undefined,
  bookId: string | undefined,
): boolean {
  return scope.kind === "book" && bookId === scope.bookId && turnState?.spoilersAllowed === true;
}

const OPENED =
  "The reader approved. For the rest of this reply, read and search past their position directly and answer from that text, not from memory of the book.";

/**
 * Offered only while this turn's book is spoiler-protected. Asking is the model's call; the
 * answer is the reader's, through the host's permission card, and lasts for
 * this reply only. A decline is final for the reply, so the reader is asked at
 * most once.
 */
export function buildSpoilerAccessTools(
  scope: ThreadScope,
  deps: RuntimeDeps,
  turnState: AgentTurnState | undefined,
): AgentTool[] {
  if (scope.kind !== "book" || !turnState?.spoilerProtected) return [];
  return [
    {
      name: SPOILER_ACCESS_TOOL,
      label: "Ask to reveal later content",
      executionMode: "sequential",
      description:
        "Ask the reader, through an in-chat card, to let this reply use content past their reading position in this narrative book. Call it only when the reader asks about what happens later, or when answering would need text past their position: never to widen a clamped search, verify a clue, or 'just in case'. The reader decides; their approval lasts for this reply only, and once they decline, stay within the boundary for the rest of it. In the same batch, put this call before the reads that need it.",
      parameters: obj({
        topic: str({
          minLength: 1,
          maxLength: 200,
          description:
            "What the reader would learn, in their language and without revealing it, e.g. 'how the trial ends' or 'who the narrator really is'.",
        }),
      }),
      execute: async (toolCallId, params, signal, onUpdate) => {
        if (turnState.spoilersAllowed) return textResult({ allowed: true, note: OPENED });
        if (turnState.spoilerAccessDeclined)
          return textResult({
            allowed: false,
            note: "The reader already declined in this reply. Do not ask again; answer within their position.",
          });
        const topic = (params as { topic: string }).topic.trim();
        if (!topic) throw new Error("topic must not be empty");
        const { answer, details } = await requestUserInteraction({
          deps,
          toolCallId,
          threadKey: threadScopeKey(scope),
          request: { kind: "permission", action: "reveal-spoilers", subject: topic },
          signal,
          onUpdate,
        });
        if (!answer.cancelled && answer.optionId === "approve") {
          turnState.spoilersAllowed = true;
          return { ...textResult({ allowed: true, note: OPENED }), details };
        }
        turnState.spoilerAccessDeclined = true;
        return {
          ...textResult({
            allowed: false,
            note: "The reader declined. Answer within their position, without naming, hinting at or negating what lies past it, and do not ask again in this reply.",
          }),
          details,
        };
      },
    },
  ];
}

/**
 * The reader's standing word on this book's spoilers, said in chat ("I don't
 * mind spoilers for this one", "stop spoiling it"). Turning protection off
 * confirms on a card, since it opens the whole book from then on; turning it on
 * only narrows what the assistant says, so it applies at once. Either way the
 * change holds for the rest of this reply, not just from the next message.
 */
export function buildSpoilerProtectionTools(
  scope: ThreadScope,
  deps: RuntimeDeps,
  turnState: AgentTurnState | undefined,
): AgentTool[] {
  if (scope.kind !== "book") return [];
  const bookId = scope.bookId;
  return [
    {
      name: SPOILER_PROTECTION_TOOL,
      label: "Book spoiler protection",
      executionMode: "sequential",
      description: `Turn this book's spoiler protection on or off from now on, when the reader says so. Off: they say, about the book going forward, that they don't mind spoilers or want it discussed freely from now on; they confirm on a card. On: they ask you to stop spoiling it, including when they complain that you just did; it applies at once. Either change also holds for the rest of this reply. A question about later content is not a request to turn protection off, even when it says "I don't mind spoilers, just tell me": that is ${SPOILER_ACCESS_TOOL}, which lasts one reply. When unsure, treat it as one-off. Never turn protection off on your own to answer a question.`,
      parameters: obj({
        enabled: bool({
          description: "true keeps what lies past the reader's position hidden; false lets you discuss the whole book.",
        }),
      }),
      execute: async (toolCallId, params, signal, onUpdate) => {
        const enabled = (params as { enabled?: unknown } | null)?.enabled;
        if (typeof enabled !== "boolean")
          throw new AppError("memory/invalid-input", "Expected spoiler protection on or off");
        const book = await deps.library.getBook(bookId);
        if (!book) throw new AppError("reader/book-not-found", "Book not found");
        const finished = book.status === "finished";
        if (enabled) {
          const receipt = await deps.bookClassification.setSpoilerProtection(bookId, true, signal);
          if (turnState) {
            if (receipt.changed) turnState.spoilerProtectionChanged = true;
            if (needsSpoilerProtection({ ...book, spoilerSensitive: true })) {
              turnState.spoilersAllowed = false;
              turnState.spoilerProtected = true;
              turnState.spoilerFence = turnState.positionFence;
              turnState.bookMemoryBoundary = chapterMemoryPolicy(
                { ...book, spoilerSensitive: true },
                turnState.positionFence?.readerChapterIndex,
              ).boundary;
            }
          }
          return textResult({
            protected: true,
            changed: receipt.changed,
            note: finished
              ? "Saved. The reader marked this book finished, so nothing in it is hidden now; protection applies again if they mark it unread."
              : receipt.changed
                ? "Protection is on. From now on, including the rest of this reply, stay within the reader's position."
                : "Protection was already on, so nothing changed: do not say you turned it on or set it up. Whatever went too far came from your answer, not the setting: acknowledge it briefly, without repeating it, and stay within the reader's position.",
          });
        }
        const snapshot = await deps.bookClassification.inspect(bookId, signal);
        if (!snapshot) throw new AppError("reader/book-not-found", "Book not found");
        if (snapshot.spoilerSensitive === false)
          return textResult({ protected: false, changed: false, note: "Protection was already off for this book." });
        const { answer, details } = await requestUserInteraction({
          deps,
          toolCallId,
          threadKey: threadScopeKey(scope),
          request: { kind: "permission", action: "turn-off-spoiler-protection", subject: book.title },
          signal,
          onUpdate,
        });
        if (answer.cancelled || answer.optionId !== "approve") {
          if (turnState) turnState.spoilerAccessDeclined = true;
          return {
            ...textResult({
              protected: true,
              changed: false,
              note: "The reader kept protection on. Answer within their position, without naming, hinting at or negating what lies past it, and do not ask again in this reply.",
            }),
            details,
          };
        }
        const receipt = await deps.bookClassification.setSpoilerProtection(bookId, false, signal);
        if (turnState) {
          if (receipt.changed) turnState.spoilerProtectionChanged = true;
          turnState.spoilerProtected = false;
          turnState.spoilersAllowed = true;
        }
        return {
          ...textResult({
            protected: false,
            changed: receipt.changed,
            note: "Protection is off for this book from now on. For the rest of this reply, read and search past the reader's position directly and answer from that text, not from memory of the book.",
          }),
          details,
        };
      },
    },
  ];
}
