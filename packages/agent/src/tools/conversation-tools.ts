/**
 * 会话工具（doc §6）：
 * - search_conversation：历史对话原话检索 ——「你上次怎么说的」必须靠原文，
 *   search_memory 只有提炼后的记忆点。
 * - list_conversation_threads：全局对话的清单（id、标题、时间），供摘要与对话管理取 id。
 * - get_conversation_insights：某书线程的滚动摘要 —— 全局线程"问某本书聊过
 *   什么"的接口，而不是把子线程转录塞进上下文。
 */
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { AppError, clipText, normalizeConversationTarget, type ConversationTarget } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import { turnsForModel } from "../runtime/history";
import { threadScopeKey, type ThreadScope } from "../thread-scope";
import { normalizeBookIdParam, requireShelfBooks } from "./current-book";
import { pageOf } from "./paging";
import { textResult } from "./tool-result";
import { arr, bool, int, num, obj, opt, str } from "@earendil-works/pi-schema";

/** "No summary yet" is true only of a conversation that exists. */
async function requireConversation(scope: ThreadScope, deps: RuntimeDeps, target: ConversationTarget): Promise<void> {
  if (target.kind === "book") return requireShelfBooks(scope, deps, target.id);
  if (threadScopeKey(scope) === `global:${target.id}`) return;
  if (!(await deps.conversationControl.listThreads()).some(({ id }) => id === target.id))
    throw new AppError("ui/invalid-target", `Unknown conversation: ${target.id}. Ids come from operation=threads.`);
}

export function buildConversationTools(scope: ThreadScope, deps: RuntimeDeps): AgentTool[] {
  const searchConversation: AgentTool = {
    name: "search_conversation",
    label: "Search past turns",
    description:
      "Search the verbatim conversation history. Use when the reader asks what was said earlier — quote the actual turns, never reconstruct them from memory. Pass SEVERAL phrasings/synonyms in `queries` in this ONE call (results are merged); recall depends on wording and each retry costs a whole round trip.",
    parameters: obj({
      queries: arr(str(), {
        minItems: 1,
        description: "Query variants, searched together. 2-4 focused variants beat one broad phrase.",
      }),
      allThreads: opt(
        bool({
          description:
            "Search every thread instead of only this one (default false; the global thread always searches all)",
        }),
      ),
    }),
    execute: async (_id, params, signal) => {
      const { queries, allThreads } = params as { queries: string[]; allThreads?: boolean };
      signal?.throwIfAborted();
      const results = await deps.conversations.searchTurns({
        queries: queries.slice(0, 8),
        threadKey: allThreads || scope.kind === "global" ? undefined : threadScopeKey(scope),
        limit: 10,
      });
      signal?.throwIfAborted();
      return textResult(turnsForModel(results));
    },
  };

  const getRecentTurns: AgentTool = {
    name: "get_recent_turns",
    label: "Recent turns",
    description:
      'Rewind: fetch the last N verbatim messages of this conversation. Your context only carries the immediately previous exchange — when the user follows up on anything older ("你上次说的那个…", "back to your earlier point"), call this FIRST instead of answering from guesswork. bookId reads another book thread\'s tail (global thread only).',
    parameters: obj({
      n: opt(num({ description: "How many recent messages to fetch (default 6, max 20)" })),
      bookId: opt(str({ description: "Book id (global thread only)" })),
    }),
    execute: async (_id, params, signal) => {
      const { n = 6, bookId } = params as { n?: number; bookId?: string };
      const normalized = normalizeBookIdParam(bookId);
      const key = normalized ? `book:${normalized}` : threadScopeKey(scope);
      signal?.throwIfAborted();
      const records = await deps.conversations.load(key);
      if (!records.length) await requireShelfBooks(scope, deps, normalized);
      signal?.throwIfAborted();
      const clamped = Math.min(Math.max(1, Math.floor(n)), 20);
      return textResult(turnsForModel(records.slice(-clamped)));
    },
  };

  const getConversationInsights: AgentTool = {
    name: "get_conversation_insights",
    label: "Conversation summary",
    description:
      "Read a stored rolling conversation summary, not verbatim history or a freshly generated summary. Choose bookId or threadId (global thread id), never both; omit both for this conversation. null means no stored summary, not no conversation. Summaries can lag recent turns. Available in global scope only; book scopes already receive their own rolling context.",
    parameters: obj({
      bookId: opt(str({ minLength: 1, maxLength: 256, description: "Book id" })),
      threadId: opt(str({ minLength: 1, maxLength: 256, description: "Global thread id from operation=threads" })),
    }),
    execute: async (_id, params, signal) => {
      signal?.throwIfAborted();
      const input = params as { bookId?: string; threadId?: string };
      if (input.bookId !== undefined && input.threadId !== undefined)
        throw new AppError("ui/invalid-target", "Choose one conversation target");
      const target = normalizeConversationTarget(
        input.bookId !== undefined
          ? { kind: "book", id: input.bookId }
          : input.threadId !== undefined
            ? { kind: "global", id: input.threadId }
            : scope.kind === "book"
              ? { kind: "book", id: scope.bookId }
              : { kind: "global", id: scope.threadId },
      );
      const summary = await deps.conversations.getInsights(`${target.kind}:${target.id}`);
      if (summary === undefined) await requireConversation(scope, deps, target);
      signal?.throwIfAborted();
      return textResult({
        ...(target.kind === "book" ? { bookId: target.id } : { threadId: target.id }),
        summary: summary ?? null,
      });
    },
  };

  const listThreads: AgentTool = {
    name: "list_conversation_threads",
    label: "Conversations",
    description:
      "List the reader's global conversations, latest first: id, title, when it was last used, and which one this is (current). Conversations about a book are not in it: each book has one, under the book's id.",
    parameters: obj({ offset: opt(int({ minimum: 0 })) }),
    execute: async (_id, params, signal) => {
      signal?.throwIfAborted();
      const { offset = 0 } = params as { offset?: number };
      const all = await deps.conversationControl.listThreads();
      signal?.throwIfAborted();
      const latest = [...all].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
      const { page, nextOffset } = pageOf(
        latest.map(({ id, title, updatedAt }) => ({
          id,
          title: title && clipText(title, 200),
          updatedAt,
          ...(scope.kind === "global" && scope.threadId === id ? { current: true } : {}),
        })),
        { offset: Math.min(offset, all.length), chars: 12_000 },
      );
      return textResult({ threads: page, total: all.length, nextOffset });
    },
  };

  return scope.kind === "book"
    ? [searchConversation, getRecentTurns]
    : [searchConversation, getRecentTurns, listThreads, getConversationInsights];
}
