/**
 * Bridges plugin-registered tools into the agent runtime's AgentTool shape
 * (docs/plugins/plugin-system.md §8): namespaced `plugin_<id>_<name>`, provenance in
 * the description so the model knows the source, JSON results. Wired into
 * RuntimeDeps.extraTools; the registry snapshot is taken per model request.
 */
import type {
  AgentExtensionContextBlock,
  AgentExtensionContextRequest,
  AgentTool,
  ExternalMemoryCandidate,
  ExternalMemoryCandidateRequest,
  ReferencePayload,
  ThreadScope,
  WordReference,
  UserInteractionPort,
} from "@read-aware/agent";
import { AppError } from "@read-aware/core";
import type { PluginAgentScope, RegisteredAgentRetrievalProvider, RegisteredTool } from "../lib/plugin-types";
import {
  getRegisteredAgentContextProviders,
  getRegisteredAgentRetrievalProviders,
  getRegisteredMemoryCandidateProviders,
  getRegisteredPluginTools,
} from "../state/plugin-store";
import { contributionText, defaultPluginText } from "../../../i18n/plugin-text";
import { actionEnabled } from "../lib/plugin-action-state";
import { confirmPluginTool } from "./plugin-tool-confirmation";
import { pluginBookCardResult } from "./plugin-book-cards";
import { proposePluginMemories } from "./plugin-memory-candidates";
import { createLogger } from "../../../platform/logger";
import { consumePluginResult } from "./plugin-result";
import { clonePluginJsonResult } from "../lib/plugin-json-result";
import { pluginCallbackOwner } from "./plugin-callback-wire";
import { pluginObjectAccessDenied } from "../../../domain/plugin-object-access";

/**
 * A card-carrying tool result (PluginToolWordCards in the contract): the
 * reader gets full word cards at the tool's position, the model only `gist`.
 * Anything that doesn't match the shape (or whose cards fail the sanity
 * check) falls back to plain JSON serialization.
 */
function toWordReferences(result: unknown): { gist: unknown; words: WordReference[] } | null {
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  const candidate = result as { gist?: unknown; wordCards?: unknown };
  if (!Array.isArray(candidate.wordCards) || candidate.wordCards.length === 0) return null;
  const words: WordReference[] = [];
  for (const card of candidate.wordCards as Array<Record<string, unknown>>) {
    const entry = card?.entry as { headword?: unknown; senses?: unknown } | undefined;
    if (
      typeof card?.term !== "string" ||
      !card.term.trim() ||
      !entry ||
      typeof entry.headword !== "string" ||
      !Array.isArray(entry.senses)
    ) {
      return null;
    }
    words.push({
      term: card.term,
      language: typeof card.language === "string" ? card.language : "",
      entry: entry as WordReference["entry"],
      source: "lookup",
    });
  }
  return { gist: candidate.gist ?? null, words };
}

function sanitize(part: string): string {
  return part.replace(/[^a-zA-Z0-9_]/g, "_");
}

/** Exposed for the chat UI too — one place defines the wire name. */
export function pluginToolName(tool: RegisteredTool): string {
  return `plugin_${sanitize(tool.pluginId)}_${sanitize(tool.name)}`;
}

const EMPTY_PARAMETERS = { type: "object", properties: {}, additionalProperties: false };
const RETRIEVAL_PARAMETERS = {
  type: "object",
  properties: {
    query: { type: "string", description: "What to find in this plugin source." },
    limit: { type: "integer", minimum: 1, maximum: 10 },
  },
  required: ["query"],
  additionalProperties: false,
};

const MAX_PROVIDER_CONTEXT_BLOCKS = 3;
const MAX_RETRIEVAL_ITEMS = 10;
const MAX_RETRIEVAL_CONTENT = 2_000;
const memoryLog = createLogger("plugin-memory-candidates");
const contextLog = createLogger("plugin-context");

function pluginScope(scope: ThreadScope): PluginAgentScope {
  return scope.kind === "book"
    ? { kind: "book", bookId: String(scope.bookId) }
    : { kind: "global", threadId: scope.threadId };
}

function supportsScope(contexts: Array<"book" | "global"> | undefined, scope: ThreadScope): boolean {
  return !contexts || contexts.includes(scope.kind);
}

function retrievalTool(provider: RegisteredAgentRetrievalProvider, scope: ThreadScope): AgentTool {
  return {
    name: `plugin_${sanitize(provider.pluginId)}_retrieve_${sanitize(provider.id)}`,
    label: provider.label,
    description: `[Plugin: ${defaultPluginText(provider.pluginName)}] ${provider.description}`,
    parameters: RETRIEVAL_PARAMETERS as AgentTool["parameters"],
    execute: async (_toolCallId, raw, signal) => {
      const check = () => {
        signal?.throwIfAborted();
        if (
          pluginCallbackOwner(provider.retrieve)?.aborted ||
          !getRegisteredAgentRetrievalProviders().includes(provider)
        ) {
          throw new AppError("plugin/unavailable", "Retrieval registration has retired");
        }
      };
      check();
      const params = (raw ?? {}) as { query?: unknown; limit?: unknown };
      const query = typeof params.query === "string" ? params.query.trim() : "";
      if (!query) throw new Error("query is required");
      const requested = typeof params.limit === "number" ? Math.floor(params.limit) : 5;
      const limit = Math.max(1, Math.min(MAX_RETRIEVAL_ITEMS, requested));
      if (provider.bookAccess && provider.bookAccess.mode !== "all") {
        if (scope.kind !== "book") throw pluginObjectAccessDenied("agent retrieval provider global scope");
        provider.assertBookAccess?.(scope.bookId);
      }
      return consumePluginResult(provider.retrieve({ scope: pluginScope(scope), query, limit }), (result) => {
        check();
        if (provider.bookAccess && provider.bookAccess.mode !== "all" && scope.kind === "book") {
          provider.assertBookAccess?.(scope.bookId);
        }
        if (!Array.isArray(result))
          throw new AppError("plugin/invalid-input", "Retrieval provider did not return a list");
        const items = result.slice(0, limit).flatMap((item) => {
          const content = typeof item?.content === "string" ? item.content.trim().slice(0, MAX_RETRIEVAL_CONTENT) : "";
          if (!content) return [];
          return [
            {
              title: typeof item.title === "string" ? item.title.trim().slice(0, 160) : undefined,
              location: typeof item.location === "string" ? item.location.trim().slice(0, 240) : undefined,
              content,
            },
          ];
        });
        return {
          content: [
            { type: "text" as const, text: JSON.stringify({ source: defaultPluginText(provider.pluginName), items }) },
          ],
          details: undefined,
        };
      });
    },
  };
}

export function getPluginAgentTools(scope: ThreadScope, interactions?: UserInteractionPort): AgentTool[] {
  const tools = getRegisteredPluginTools()
    .filter(actionEnabled)
    .filter((tool) => !tool.contexts || tool.contexts.includes(scope.kind))
    .map(
      (tool): AgentTool => ({
        name: pluginToolName(tool),
        label: tool.label ? contributionText(tool.label) : `${contributionText(tool.pluginName)} · ${tool.name}`,
        // Provenance stays visible to the model; plugins describe only behavior.
        description: `[Plugin: ${defaultPluginText(tool.pluginName)}] ${tool.description}`,
        // pi validates the arguments against any JSON Schema (coercing loosely
        // typed values first), so plain JSON Schema is the honest input type here.
        parameters: (tool.parameters ?? EMPTY_PARAMETERS) as AgentTool["parameters"],
        executionMode: tool.approval === "required" ? "sequential" : undefined,
        execute: async (toolCallId, params, signal, onUpdate) => {
          signal?.throwIfAborted();
          if (tool.approval !== undefined && tool.approval !== "required")
            throw new AppError("plugin/invalid-input", "Invalid tool approval policy");
          const confirmation =
            tool.approval === "required"
              ? await confirmPluginTool({ tool, scope, interactions, toolCallId, params, signal, onUpdate })
              : undefined;
          if (confirmation && !confirmation.approved)
            return {
              content: [{ type: "text" as const, text: JSON.stringify({ executed: false, reason: "declined" }) }],
              details: confirmation.details,
            };
          signal?.throwIfAborted();
          if (tool.bookAccess && tool.bookAccess.mode !== "all") {
            if (scope.kind !== "book") throw pluginObjectAccessDenied("agent tool global scope");
            tool.assertBookAccess?.(scope.bookId);
          }
          const result = await consumePluginResult(
            tool.execute(confirmation?.params ?? ((params ?? {}) as Record<string, unknown>)),
            clonePluginJsonResult,
          );
          if (tool.bookAccess && tool.bookAccess.mode !== "all" && scope.kind === "book") {
            tool.assertBookAccess?.(scope.bookId);
          }
          const bookCards = await pluginBookCardResult(result, scope, tool.resolveBookCards, signal);
          if (bookCards)
            return {
              content: [{ type: "text" as const, text: JSON.stringify(bookCards.ack) }],
              details: {
                ...confirmation?.details,
                ...(bookCards.books.length ? { reference: { kind: "books" as const, books: bookCards.books } } : {}),
              },
            };
          const cards = toWordReferences(result);
          if (cards) {
            const reference: ReferencePayload = { kind: "words", words: cards.words };
            return {
              content: [{ type: "text" as const, text: JSON.stringify(cards.gist) }],
              details: { ...confirmation?.details, reference },
            };
          }
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result ?? null) }],
            details: confirmation?.details,
          };
        },
      }),
    );
  const retrieval = getRegisteredAgentRetrievalProviders()
    .filter((provider) => supportsScope(provider.contexts, scope))
    .map((provider) => retrievalTool(provider, scope));
  return [...tools, ...retrieval];
}

export async function getPluginAgentContext(
  request: AgentExtensionContextRequest,
): Promise<AgentExtensionContextBlock[]> {
  const providers = getRegisteredAgentContextProviders().filter((provider) =>
    supportsScope(provider.contexts, request.scope),
  );
  const settled = await Promise.allSettled(
    providers.map(async (provider) => {
      const active = () =>
        !request.signal?.aborted &&
        !pluginCallbackOwner(provider.provide)?.aborted &&
        getRegisteredAgentContextProviders().includes(provider);
      if (!active()) return [];
      if (provider.bookAccess && provider.bookAccess.mode !== "all") {
        if (request.scope.kind !== "book") throw pluginObjectAccessDenied("agent context provider global scope");
        provider.assertBookAccess?.(request.scope.bookId);
      }
      return consumePluginResult(
        provider.provide({
          scope: pluginScope(request.scope),
          userText: request.userText,
        }),
        (blocks) => {
          if (!active()) return [];
          if (provider.bookAccess && provider.bookAccess.mode !== "all" && request.scope.kind === "book") {
            provider.assertBookAccess?.(request.scope.bookId);
          }
          if (!Array.isArray(blocks))
            throw new AppError("plugin/invalid-input", "Context provider did not return a list");
          return blocks.slice(0, MAX_PROVIDER_CONTEXT_BLOCKS).map((block) => {
            if (
              !block ||
              typeof block.content !== "string" ||
              (block.title !== undefined && typeof block.title !== "string")
            ) {
              throw new AppError("plugin/invalid-input", "Context provider returned an invalid block");
            }
            return {
              source: `${defaultPluginText(provider.pluginName)} (${provider.pluginId}/${provider.id})`,
              title: block.title,
              content: block.content,
            };
          });
        },
      );
    }),
  );
  return settled.flatMap((result, index) => {
    if (result.status === "fulfilled") {
      const provider = providers[index]!;
      return !request.signal?.aborted &&
        !pluginCallbackOwner(provider.provide)?.aborted &&
        getRegisteredAgentContextProviders().includes(provider)
        ? result.value
        : [];
    }
    contextLog.warn("Plugin context provider failed", result.reason);
    return [];
  });
}

export async function getPluginMemoryCandidates(
  request: ExternalMemoryCandidateRequest,
): Promise<ExternalMemoryCandidate[]> {
  const providers = getRegisteredMemoryCandidateProviders().filter((provider) =>
    supportsScope(provider.contexts, request.scope),
  );
  const settled = await Promise.allSettled(providers.map((provider) => proposePluginMemories(provider, request)));
  return settled.flatMap((result) => {
    if (result.status === "fulfilled") return result.value;
    memoryLog.warn("Plugin memory proposal failed", result.reason);
    return [];
  });
}
