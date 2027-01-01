import type { AgentTool } from "@earendil-works/pi-agent-core";
import { AppError, clipText, normalizeConversationTarget, type ConversationTarget } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import { threadScopeKey, type ThreadScope } from "../thread-scope";
import { shelfBook } from "./current-book";
import { requestUserInteraction } from "./user-interaction";
import { textResult } from "./tool-result";
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";

/** What the reader knows a conversation by: its book's title, or its own, or how it began. */
async function nameOf(deps: RuntimeDeps, { kind, id }: ConversationTarget): Promise<string> {
  if (kind === "book") return (await shelfBook(deps, id)).title;
  const thread = (await deps.conversationControl.listThreads()).find((entry) => entry.id === id);
  if (!thread)
    throw new AppError("ui/invalid-target", `Unknown conversation: ${id}. Ids come from query_conversation.`);
  const opening = async () =>
    (await deps.conversations.load(`global:${id}`)).find((turn) => turn.role === "user" && turn.content.trim())
      ?.content ?? "…";
  return clipText((thread.title?.trim() || (await opening())).replace(/\s+/gu, " ").trim(), 120);
}

/** Global only: a book has one conversation, and it cannot clear itself while it is answering. */
export function buildConversationControlTools(scope: ThreadScope, deps: RuntimeDeps): AgentTool[] {
  if (scope.kind !== "global") return [];
  return [
    {
      name: "manage_conversation",
      label: "Manage conversation",
      executionMode: "sequential",
      description:
        "Start a new empty global conversation (create), make an existing one the current one (select), or erase a conversation's messages after the reader approves (clear). Ids of global conversations come from query_conversation(operation=threads); a book's conversation is {kind: book, id: its book id}. Create and select do not change the page: call navigate_app with agent to show it. Clear does not erase long-term memories or undo anything a tool did, and is refused for the conversation you are answering in: the reader clears that one from its own menu. Never sends a message.",
      parameters: obj({
        action: oneOf(["create", "select", "clear"]),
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
          if (input.target !== undefined) throw new AppError("ui/invalid-target", "A new conversation has no target");
          return textResult(await deps.conversationControl.createThread(signal));
        }
        const target = normalizeConversationTarget(input.target!);
        if (input.action === "select") {
          if (target.kind !== "global") throw new AppError("ui/invalid-target", "Select requires a global thread");
          return textResult(await deps.conversationControl.selectThread(target.id, signal));
        }
        if (input.action !== "clear") throw new AppError("ui/invalid-target", "Unknown conversation action");
        if (threadScopeKey(scope) === `${target.kind}:${target.id}`)
          throw new AppError("ui/unavailable", "The conversation running this tool cannot clear itself");
        const subject = await nameOf(deps, target);
        if (!(await deps.conversations.load(`${target.kind}:${target.id}`)).length)
          return textResult({ cleared: false, reason: "That conversation has no messages." });
        signal?.throwIfAborted();
        const { answer, details } = await requestUserInteraction({
          deps,
          toolCallId,
          threadKey: threadScopeKey(scope),
          signal,
          onUpdate,
          request: { kind: "permission", action: "clear-conversation", subject },
        });
        if (answer.cancelled || answer.optionId !== "approve") return { ...textResult({ cleared: false }), details };
        return { ...textResult(await deps.conversationControl.clear(target, signal)), details };
      },
    },
  ];
}
