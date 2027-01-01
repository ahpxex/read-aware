import type { AgentTool } from "@earendil-works/pi-agent-core";
import { AppError, normalizeConversationTarget, type ConversationTarget } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import { threadScopeKey, type ThreadScope } from "../thread-scope";
import { requestUserInteraction } from "./user-interaction";
import { textResult } from "./tool-result";
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";

export function buildConversationControlTools(scope: ThreadScope, deps: RuntimeDeps): AgentTool[] {
  const tools: AgentTool[] = [
    {
      name: "get_conversation_state",
      label: "Conversation state",
      description:
        "Read live mounted conversation loading/streaming state and selected global draft identity. Book scope sees only its own session. Global scope also lists up to 100 persisted non-empty threads; empty drafts have no transcript row. Selection does not mean the conversation page is visible. No message text or private settings are returned.",
      parameters: obj({}),
      execute: async (_id, _params, signal) => {
        signal?.throwIfAborted();
        const state = await deps.conversationControl.snapshot();
        const threads = scope.kind === "global" ? await deps.conversationControl.listThreads() : [];
        signal?.throwIfAborted();
        return textResult({
          ...state,
          selectedGlobalThreadId: scope.kind === "global" ? state.selectedGlobalThreadId : null,
          sessions:
            scope.kind === "global"
              ? state.sessions
              : state.sessions.filter((item) => item.kind === "book" && item.id === scope.bookId),
          threads: threads.slice(0, 100).map(({ id, updatedAt }) => ({ id, updatedAt })),
          moreThreads: threads.length > 100,
        });
      },
    },
    {
      name: "manage_conversation",
      label: "Manage conversation",
      executionMode: "sequential",
      description:
        "Create a selected empty global draft, select an existing global thread, stop another live conversation, or clear a transcript after user approval. Creating/selecting changes the saved selection, not app navigation; use navigate_app to show the Context page. This management tool is available only in global scope. Stop/clear of the thread executing this tool is refused to prevent self-cancellation or deadlock; use the host chat controls for that. Clear drains live turns before removal, clears hidden thread state/insights, but does not erase long-term memories, event history, or completed tool effects. Never sends or fabricates a user message.",
      parameters: obj({
        action: oneOf(["create", "select", "stop", "clear"]),
        target: opt(
          obj({
            kind: oneOf(["book", "global"]),
            id: str({ minLength: 1, maxLength: 256 }),
          }),
        ),
      }),
      execute: async (toolCallId, params, signal, onUpdate) => {
        signal?.throwIfAborted();
        const input = params as { action: string; target?: ConversationTarget };
        if (input.action === "create") {
          if (scope.kind !== "global" || input.target !== undefined)
            throw new AppError("ui/invalid-target", "Only global threads create drafts without a target");
          return textResult(await deps.conversationControl.createThread(signal));
        }
        const target = normalizeConversationTarget(input.target!);
        if (scope.kind === "book" && (target.kind !== "book" || target.id !== scope.bookId))
          throw new AppError("reader/out-of-scope", "Conversation is outside this book");
        if (input.action === "select") {
          if (scope.kind !== "global" || target.kind !== "global")
            throw new AppError("ui/invalid-target", "Select requires a global thread");
          return textResult(await deps.conversationControl.selectThread(target.id, signal));
        }
        if (!["stop", "clear"].includes(input.action))
          throw new AppError("ui/invalid-target", "Unknown conversation action");
        if (threadScopeKey(scope) === `${target.kind}:${target.id}`)
          throw new AppError("ui/unavailable", "Use host controls to stop or clear the conversation running this tool");
        if (input.action === "stop") return textResult(await deps.conversationControl.stop(target, signal));
        const { answer, details } = await requestUserInteraction({
          deps,
          toolCallId,
          threadKey: threadScopeKey(scope),
          signal,
          onUpdate,
          request: { kind: "permission", action: "clear-conversation", subject: `${target.kind}:${target.id}` },
        });
        if (answer.cancelled || answer.optionId !== "approve") return { ...textResult({ cleared: false }), details };
        return { ...textResult(await deps.conversationControl.clear(target, signal)), details };
      },
    },
  ];
  return scope.kind === "book" ? tools.slice(0, 1) : tools;
}
