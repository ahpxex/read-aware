/**
 * 产品里的 AgentRuntime 单例：由 Settings → AI 的 BYOK 配置装配
 * （账户映射见 ./account）。配置变化时重建（线程会重新水化，转录在 store 里，无损）。
 */
import {
  createAgentRuntime,
  accountCredential,
  type AgentRuntime,
  type ThreadScope,
  threadScopeKey,
} from "@read-aware/agent";
import type { Id } from "@read-aware/core";
import { getDefaultStore } from "jotai";
import { appHttpFetch } from "@/platform/http-client";
import { rereadSecrets } from "@/platform/secret-store";
import {
  pluginAgentContextProvidersAtom,
  pluginMemoryCandidateProvidersAtom,
} from "@/features/plugins/state/plugin-store";
import { getAIConfig, type OpenRouterRoutingConfig } from "../lib/ai-config";
import { aiConsentMissing, requestAIConsent } from "../lib/ai-consent";
import { accountFromConfig, credentialReadFailure } from "./account";
import { buildRuntimeDeps } from "./ports";
import {
  clearStoredConversationInsights,
  getStoredConversationInsights,
  putStoredConversationInsights,
} from "./ports/conversation-port";
import "../lib/model-catalog";

let cached: { key: string; runtime: AgentRuntime } | null = null;

// Tool/retrieval registrations are refreshed at each model request by AgentThread.
// Do not discard a book's chapter session when only its available tools change.
getDefaultStore().sub(pluginAgentContextProvidersAtom, () => {
  cached?.runtime.invalidateAgents();
});
getDefaultStore().sub(pluginMemoryCandidateProvidersAtom, () => {
  cached?.runtime.invalidateAgents();
});

/** 用户配置的 OpenRouter 上游路由 → pi-ai 的 compat.openRouterRouting。 */
function routingTransform(routing: OpenRouterRoutingConfig | undefined) {
  if (!routing) return undefined;
  const preference = {
    ...(routing.order?.length ? { order: routing.order } : {}),
    ...(routing.sort ? { sort: routing.sort } : {}),
    allow_fallbacks: routing.allowFallbacks !== false,
  };
  return <T extends { provider: string; compat?: object }>(model: T): T =>
    model.provider === "openrouter" ? { ...model, compat: { ...model.compat, openRouterRouting: preference } } : model;
}

function configuredRuntime(): AgentRuntime | null {
  const config = getAIConfig();
  if (!config || !config.model.trim()) return null;

  const { account, models, thinking } = accountFromConfig(config);
  if (!accountCredential(account).trim()) return null;
  const routing = config.provider === "openrouter" ? config.openRouterRouting : undefined;

  const key = JSON.stringify([account, models, thinking, routing ?? null]);
  if (cached?.key !== key) {
    cached = {
      key,
      runtime: createAgentRuntime({
        deps: buildRuntimeDeps(),
        account,
        models,
        thinking,
        fetch: appHttpFetch,
        transformModel: routingTransform(routing),
      }),
    };
  }
  return cached.runtime;
}

/**
 * The runtime for work ReadAware does by itself: null when AI is not set up,
 * and while the reader has not allowed sending text to the service (iPhone and
 * iPad). It never asks; `resolveAgentRuntime` does, for a request they made.
 */
export function getAgentRuntime(): AgentRuntime | null {
  const config = getAIConfig();
  return config && !aiConsentMissing(config) ? configuredRuntime() : null;
}

/** Why a configured account's credential reads empty when the store failed to read it, or null. */
function unreadCredential(): Error | null {
  const config = getAIConfig();
  return config?.model.trim() ? credentialReadFailure(config) : null;
}

/**
 * The runtime for a request about to start, or null when AI is not set up.
 * When it is missing only because the store failed to read a saved
 * credential, the store is asked again first, so one busy moment at launch
 * does not leave AI unset for the session; a credential still unreadable
 * rejects with that read's failure, never as "not set up". Where sending text
 * needs the reader's permission first, it asks, and a no rejects with
 * `ai/consent-required`.
 */
export async function resolveAgentRuntime(): Promise<AgentRuntime | null> {
  const runtime = await readRuntime();
  const config = getAIConfig();
  if (!runtime || !config || !aiConsentMissing(config)) return runtime;
  await requestAIConsent(config);
  // The settings may have changed under the question.
  return getAgentRuntime();
}

async function readRuntime(): Promise<AgentRuntime | null> {
  const runtime = configuredRuntime();
  if (runtime || !unreadCredential()) return runtime;
  await rereadSecrets();
  const reread = configuredRuntime();
  if (reread) return reread;
  const failure = unreadCredential();
  if (failure) throw failure;
  return null;
}

/** Clear hidden pi state when the corresponding persisted conversation is removed. */
/** The thread's saved transcript changed beside the chat: its next turn starts from what is saved. */
export function resetAgentThread(kind: "book" | "global", id: string): void {
  const scope: ThreadScope = kind === "book" ? { kind: "book", bookId: id as Id } : { kind: "global", threadId: id };
  cached?.runtime.resetThread(scope);
}

/** The agent lets go of a thread that is deleted. Answers with its running summary of it, for `recallAgentThread`. */
export async function discardAgentThread(
  kind: "book" | "global",
  id: string,
  origin: import("@/platform/domain-actor").DomainActor = "agent",
): Promise<string | undefined> {
  const scope: ThreadScope = kind === "book" ? { kind: "book", bookId: id as Id } : { kind: "global", threadId: id };
  const summary = getStoredConversationInsights(threadScopeKey(scope));
  if (cached) {
    await cached.runtime.discardThread(scope, (key) => clearStoredConversationInsights(key, origin));
  } else {
    await clearStoredConversationInsights(threadScopeKey(scope), origin);
  }
  return summary;
}

/** A deleted thread is back: so is the agent's summary of it, unless it has written another. */
export async function recallAgentThread(
  kind: "book" | "global",
  id: string,
  summary: string,
  origin: import("@/platform/domain-actor").DomainActor = "agent",
): Promise<void> {
  const scope: ThreadScope = kind === "book" ? { kind: "book", bookId: id as Id } : { kind: "global", threadId: id };
  const key = threadScopeKey(scope);
  if (getStoredConversationInsights(key) === undefined) await putStoredConversationInsights(key, summary, origin);
}
