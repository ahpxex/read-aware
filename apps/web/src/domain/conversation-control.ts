import { observeSnapshot } from "./snapshot-observation";
import { actorFromEvent, copyEventCause, causalActor, type DomainActor } from "../platform/domain-actor";
import {
  AppError,
  normalizeConversationTarget,
  type ConversationTarget,
  type ConversationRuntimeSnapshot,
} from "@read-aware/core";
import { getDefaultStore } from "jotai";
import {
  activeGlobalThreadSourceAtom,
  activeGlobalThreadAtom,
  selectGlobalThread,
} from "../features/ai/state/global-thread";
import {
  clearConversation,
  deleteConversation,
  listGlobalThreads,
  newGlobalThreadId,
  removeConversationMessages,
  restoreConversation,
  type DeletedMessages,
} from "../features/ai/lib/conversation-store";
import { getBookRecord } from "../features/library/lib/library-db";
import { emitAppEvent } from "../platform/app-events";
import { createLogger } from "../platform/logger";
import { ConversationRuntime } from "./conversation-runtime";
import { ConversationTurnRequests } from "./conversation-turn-requests";

const log = createLogger("conversation-control");
export const conversationRuntime = new ConversationRuntime((error) => log.warn("Conversation lifecycle failed", error));
export const conversationTurnRequests = new ConversationTurnRequests((origin) => conversationRuntime.changed(origin));
const store = getDefaultStore();
store.sub(activeGlobalThreadSourceAtom, () =>
  conversationRuntime.changed(actorFromEvent(store.get(activeGlobalThreadSourceAtom))),
);
export function conversationSnapshot(): ConversationRuntimeSnapshot {
  return copyEventCause(conversationRuntime.provenance(), {
    revision: conversationRuntime.revision,
    selectedGlobalThreadId: store.get(activeGlobalThreadAtom),
    sessions: conversationRuntime.snapshot(),
  });
}
let observers = 0;
export function observeConversations(
  handler: (value: ConversationRuntimeSnapshot, source: object) => unknown,
  origin: DomainActor = "system",
  lifetime?: AbortSignal,
) {
  lifetime?.throwIfAborted();
  if (typeof handler !== "function") throw new AppError("ui/invalid-target", "Expected conversation observer");
  if (observers >= 64) throw new AppError("ui/observer-limit", "Too many conversation observers");
  observers++;
  let stopped = false,
    off: () => void;
  try {
    off = observeSnapshot(
      conversationSnapshot,
      (notify) => conversationRuntime.observe(notify),
      handler,
      (error) => log.warn("Conversation observer failed", error),
      origin,
    );
  } catch (error) {
    observers--;
    throw error;
  }
  const stop = () => {
    if (stopped) return;
    stopped = true;
    observers--;
    off();
    lifetime?.removeEventListener("abort", stop);
  };
  lifetime?.addEventListener("abort", stop, { once: true });
  if (lifetime?.aborted) stop();
  return stop;
}

/** What a delete took out of a conversation, for `restore`. */
export type DeletedConversation = Readonly<{
  target: ConversationTarget;
  messages: DeletedMessages;
  /** A thread deleted whole: the agent's running summary of it. */
  insights?: string;
}>;

/** The agent's next turn in a conversation starts from what is saved now. */
async function forgetAgentTranscript(target: ConversationTarget): Promise<void> {
  // Lazy import avoids making the Agent's port construction import its own runtime.
  const { resetAgentThread } = await import("../features/ai/agent/agent-runtime");
  conversationRuntime
    .whenFree(target.id, () => resetAgentThread(target.kind, target.id))
    .catch((error: unknown) => log.warn("The agent may still go by the conversation as it was", error));
}

export function conversationCommands(origin: DomainActor) {
  const validate = async (input: ConversationTarget, signal?: AbortSignal) => {
    const target = normalizeConversationTarget(input);
    signal?.throwIfAborted();
    if (target.kind === "book" && !(await getBookRecord(target.id)))
      throw new AppError("library/book-not-found", "Conversation book does not exist");
    signal?.throwIfAborted();
    return target;
  };
  /** Empty a conversation by `empty`, once nothing runs in it and the agent has let go of it. */
  const emptied = async <T>(
    input: ConversationTarget,
    signal: AbortSignal | undefined,
    empty: (target: ConversationTarget, source: DomainActor) => Promise<T>,
  ) => {
    const source = causalActor(origin);
    const target = await validate(input, signal);
    conversationTurnRequests.cancelTarget(target.id, source);
    const result = await conversationRuntime.quiesce(
      target.id,
      async () => {
        const { discardAgentThread } = await import("../features/ai/agent/agent-runtime");
        signal?.throwIfAborted();
        const insights = await discardAgentThread(target.kind, target.id, source);
        signal?.throwIfAborted();
        const value = await empty(target, source);
        emitAppEvent("conversations-changed", {}, source);
        return { value, insights };
      },
      signal,
      source,
    );
    return { target, ...result };
  };
  return {
    requestTurn: async (
      input: import("@read-aware/core").ConversationTurnRequest,
      signal?: AbortSignal,
      onRetire?: () => void,
    ) => conversationTurnRequests.request(origin, input, signal, onRetire),
    cancelTurnRequest: async (id: string, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      return conversationTurnRequests.cancel(origin, id);
    },
    createThread: async (signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const id = newGlobalThreadId();
      await selectGlobalThread(id, origin, signal);
      return { status: "completed" as const, target: { kind: "global" as const, id }, draft: true as const };
    },
    selectThread: async (threadId: string, signal?: AbortSignal) => {
      const target = normalizeConversationTarget({ kind: "global", id: threadId });
      signal?.throwIfAborted();
      if (
        store.get(activeGlobalThreadAtom) !== target.id &&
        !(await listGlobalThreads()).some((thread) => thread.id === target.id)
      ) {
        throw new AppError("ui/invalid-target", "Global conversation does not exist");
      }
      await selectGlobalThread(target.id, origin, signal);
      return { status: "completed" as const, target };
    },
    stop: async (input: ConversationTarget, signal?: AbortSignal) => {
      const source = causalActor(origin);
      const target = await validate(input, signal);
      conversationTurnRequests.cancelTarget(target.id, source);
      await conversationRuntime.quiesce(target.id, async () => {}, signal, source);
      return { status: "completed" as const, target };
    },
    /**
     * Remove messages from a conversation: a note's exchanges, deleted from
     * beside the page. They go at once, a turn that is running goes on
     * without them, and the agent's next turn starts from what is saved.
     * What was deleted comes back with `restore`.
     */
    removeMessages: async (input: ConversationTarget, messageIds: readonly string[], signal?: AbortSignal) => {
      const source = causalActor(origin);
      const target = await validate(input, signal);
      const messages = await removeConversationMessages(target.id, messageIds, source);
      emitAppEvent("conversations-changed", {}, source);
      await forgetAgentTranscript(target);
      const deleted: DeletedConversation = { target, messages };
      return { status: "completed" as const, target, deleted };
    },
    /** Delete a global thread whole; it comes back, summary and all, with `restore`. */
    deleteThread: async (threadId: string, signal?: AbortSignal) => {
      const { target, value, insights } = await emptied({ kind: "global", id: threadId }, signal, (thread, source) =>
        deleteConversation(thread.id, source, signal),
      );
      const deleted: DeletedConversation = { target, messages: value, insights };
      return { status: "completed" as const, target, deleted };
    },
    /** Undo a delete: what it took out is in its conversation again, where it was. */
    restore: async (deleted: DeletedConversation) => {
      const source = causalActor(origin);
      const target = await validate(deleted.target);
      await restoreConversation(deleted.messages, source);
      if (deleted.insights !== undefined) {
        const { recallAgentThread } = await import("../features/ai/agent/agent-runtime");
        // Without it the conversation is back all the same, and the agent writes a new summary.
        await recallAgentThread(target.kind, target.id, deleted.insights, source).catch((error: unknown) =>
          log.warn("A restored conversation came back without its summary", error),
        );
      }
      emitAppEvent("conversations-changed", {}, source);
      await forgetAgentTranscript(target);
      return { status: "completed" as const, target };
    },
    clear: async (input: ConversationTarget, signal?: AbortSignal) => {
      const { target } = await emptied(input, signal, (conversation, source) =>
        clearConversation(conversation.id, source, signal),
      );
      return { status: "completed" as const, target };
    },
  };
}
