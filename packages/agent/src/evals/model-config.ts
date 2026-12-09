import { readPiCliKey } from "../dev-key";
import type { LlmAccount } from "../models/accounts";
import { accountCredential, accountProviderId, createModelResolver } from "../models/accounts";
import { parseCatalogModels } from "../models/catalog-data";
import { createCompleteFn } from "../models/complete";
import { isCustomOpenAIApi } from "../models/custom-openai";
import { KNOWN_PROVIDERS, type KnownProviderId, type ProviderRegistry } from "../models/registry";
import type { ThinkingLevel } from "../models/roles";
import { PiCliCredentialStore } from "./pi-cli-credentials";
import { buildBuiltinProviderRegistry } from "./builtin-registry";

/**
 * eval/dev 链路的 registry：挂上 pi CLI 的凭证仓，OAuth 订阅 provider
 * （openai-codex 等）由 pi-ai 自动解析并刷新 token；api-key provider 的
 * 显式 apiKey override 优先级更高，行为不变。
 */
export function evalProviderRegistry(): ProviderRegistry {
  return buildBuiltinProviderRegistry({ credentials: new PiCliCredentialStore() });
}

/** 走 pi-ai 凭证仓解析（无 auth.apiKey 声明）的订阅式 provider。 */
const OAUTH_PROVIDERS = new Set<KnownProviderId>(["openai-codex"]);

const envKeys: Record<KnownProviderId, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  "openai-codex": "OPENAI_CODEX_ACCESS_TOKEN",
  openrouter: "OPENROUTER_API_KEY",
  zai: "ZAI_API_KEY",
  "zai-coding-cn": "ZAI_CODING_CN_API_KEY",
  google: "GOOGLE_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  xai: "XAI_API_KEY",
  groq: "GROQ_API_KEY",
  mistral: "MISTRAL_API_KEY",
  moonshotai: "MOONSHOTAI_API_KEY",
  "ollama-cloud": "OLLAMA_API_KEY",
  "vercel-ai-gateway": "AI_GATEWAY_API_KEY",
};

export interface ResolvedEvalModel {
  account: LlmAccount;
  modelId: string;
}

/**
 * Evals run on DeepSeek's own API unless a command names another provider:
 * the eval runner, the digest generator and the classifier check share this
 * one default, so a baseline and the fixtures it reads come from one model.
 */
export const EVAL_DEFAULT_PROVIDER: KnownProviderId = "deepseek";

/**
 * medium 是产品默认档，也是回归基线该量的档位；off 只该在刻意省钱的
 * 快扫时显式传（跨档位的 trend 对比会被标 INCOMPARABLE）。
 */
export const EVAL_DEFAULT_THINKING_LEVEL: ThinkingLevel = "medium";

/**
 * provider 未指定模型时的 eval 缺省。目录里"第一个 reasoning 模型"是碰运气，
 * 所以每个会被用到的 provider 都显式钉住。
 *
 * DeepSeek 官方档是 `deepseek-flash`：官方接口只提供这一个 flash id（滚动
 * 指向当前的 Flash 版本，2026-11-16 为 V4.1 Flash）。
 *
 * OpenRouter 上不带日期的 `deepseek/deepseek-v4-flash` 是 0423 旧快照
 * （目录名 "DeepSeek V4 Flash 0423"），不是滚动别名——新快照走独立 slug，
 * 所以那里钉带日期的 0731；它与官方 `deepseek-flash` 不是同一个版本，
 * 两边的结果不可比。
 */
const EVAL_DEFAULT_MODELS: Partial<Record<KnownProviderId, string>> = {
  deepseek: "deepseek-flash",
  openrouter: "deepseek/deepseek-v4-flash-0731",
  // Coding Plan 包月端点：catalog 滞后（此刻只收录到 5.2），id 会原样透传，
  // 端点实测认识 glm-5.3——不钉住会碰运气落到目录第一个 reasoning 模型。
  "zai-coding-cn": "glm-5.3",
  // Codex 订阅（pi CLI oauth）：不钉住会落到目录第一个 reasoning 模型。
  "openai-codex": "gpt-5.6-luna",
  // Ollama Cloud：与 OpenRouter 上钉的快照同模型（deepseek-v4-flash 0731），
  // 这两个 host 之间的结果才可比。
  "ollama-cloud": "deepseek-v4-flash:0731",
};

/** The model id an eval run uses for `provider` when the command names none. */
export function evalDefaultModelId(provider: KnownProviderId): string | undefined {
  return EVAL_DEFAULT_MODELS[provider];
}

/**
 * eval 侧的 OpenRouter 上游路由：Baidu（千帆）fp8 端点首选——同快照同量化，
 * 目录价还带 ~49% 折扣，实付约为 CoreWeave 的一半；CoreWeave 列为显式次选，
 * 不可用时允许回退——eval 不该因单一上游抖动而全挂。只影响 eval/开发
 * 链路；产品用户的 OpenRouter 路由归他们自己的账户偏好。
 */
const OPENROUTER_EVAL_ROUTING = {
  order: ["baidu", "coreweave"],
  allow_fallbacks: true,
} as const;

/** 给 eval 解析出的模型注入路由偏好（仅 openrouter；其余原样返回）。 */
export function applyEvalRouting<T extends { provider: string; id?: string; maxTokens?: number; compat?: object }>(
  model: T,
): T {
  if (model.provider !== "openrouter") return model;
  return {
    ...model,
    // The SDK's 0731 catalog advertises 943,718 output tokens. That exceeds
    // the preferred Baidu endpoint's completion limit (131,072) and CoreWeave's (235,929), and a
    // fallback rejected input + output exceeding its context window. Keep the
    // fixed eval snapshot within Baidu's documented completion capacity.
    // Verified 2026-09-13: /api/v1/models/deepseek/deepseek-v4-flash-0731/endpoints
    ...(model.id === "deepseek/deepseek-v4-flash-0731"
      ? { maxTokens: Math.min(model.maxTokens ?? 131_072, 131_072) }
      : {}),
    compat: { ...model.compat, openRouterRouting: OPENROUTER_EVAL_ROUTING },
  };
}

export function resolveEvalModel(
  registry: ProviderRegistry,
  providerInput: string,
  requestedModel?: string,
): ResolvedEvalModel {
  const providerArg = providerInput.trim();
  if (providerArg === "custom" || providerArg === "custom-openai") {
    const baseUrl = process.env.READAWARE_EVAL_BASE_URL?.trim() ?? "";
    const apiKey = process.env.READAWARE_EVAL_API_KEY?.trim() ?? "";
    const modelId = requestedModel?.trim() ?? process.env.READAWARE_EVAL_MODEL?.trim() ?? "";
    const rawApi = process.env.READAWARE_EVAL_API ?? "openai-completions";
    if (!baseUrl || !apiKey || !modelId || !isCustomOpenAIApi(rawApi)) {
      throw new Error(
        "custom eval requires READAWARE_EVAL_BASE_URL, READAWARE_EVAL_API_KEY, a model, and a valid READAWARE_EVAL_API",
      );
    }
    return {
      account: {
        kind: "api-key",
        provider: "custom-openai",
        apiKey,
        baseUrl,
        api: rawApi,
        supportsThinking: process.env.READAWARE_EVAL_THINKING !== "off",
      },
      modelId,
    };
  }

  if (!KNOWN_PROVIDERS.includes(providerArg as KnownProviderId)) {
    throw new Error(`unknown provider ${JSON.stringify(providerArg)}`);
  }
  const provider = providerArg as KnownProviderId;
  const apiKey = process.env[envKeys[provider]] ?? readPiCliKey(provider) ?? "";
  if (!apiKey && !OAUTH_PROVIDERS.has(provider)) {
    throw new Error(`no API key: set ${envKeys[provider]} or configure pi CLI auth`);
  }
  if (OAUTH_PROVIDERS.has(provider) && !apiKey) {
    throw new Error(
      `provider ${provider} needs a pi CLI oauth login (run \`pi\` and sign in) — no entry found in ~/.pi/agent/auth.json`,
    );
  }
  const catalog = registry.getModels(provider);
  const modelId =
    requestedModel?.trim() ||
    EVAL_DEFAULT_MODELS[provider] ||
    catalog.find((model) => model.reasoning)?.id ||
    catalog[0]?.id;
  if (!modelId) throw new Error(`provider ${provider} has no registered model`);
  return { account: { kind: "api-key", provider, apiKey }, modelId };
}

/** The host-independent HTTP the eval CLI runs on; tests substitute their own. */
type CatalogFetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * The app resolves models from pi.dev's remote catalog (models/catalog-store.ts),
 * while the eval registry carries the SDK's bundled inventory, which lags it. A
 * requested id the bundled inventory lacks takes its descriptor from the same
 * remote catalog the app reads, so the run sends what the app would send. Ids
 * the bundled inventory has keep it, so pinned baselines do not move with the
 * remote catalog; ids the remote catalog lacks keep the pass-through.
 */
export async function includeRemoteCatalogModel(
  registry: ProviderRegistry,
  providerInput: string,
  modelId: string,
  fetch: CatalogFetch = globalThis.fetch,
): Promise<void> {
  const provider = providerInput.trim() as KnownProviderId;
  if (
    !KNOWN_PROVIDERS.includes(provider) ||
    OAUTH_PROVIDERS.has(provider) ||
    provider === "ollama-cloud" ||
    registry.getModel(provider, modelId)
  )
    return;
  const existing = registry.getProvider(provider);
  if (!existing) return;
  const response = await fetch(`https://pi.dev/api/models/providers/${encodeURIComponent(provider)}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`model catalog HTTP ${response.status}: ${provider}`);
  const model = parseCatalogModels(provider, await response.json()).find((entry) => entry.id === modelId);
  if (!model) return;
  const bundled = existing.getModels();
  registry.setProvider({ ...existing, getModels: () => [...bundled, model] });
}

/** {@link resolveEvalModel}, with a model only the remote catalog knows registered first. */
export async function resolveEvalModelFromCatalogs(
  registry: ProviderRegistry,
  providerInput: string,
  requestedModel?: string,
): Promise<ResolvedEvalModel> {
  const resolved = resolveEvalModel(registry, providerInput, requestedModel);
  await includeRemoteCatalogModel(registry, providerInput, resolved.modelId);
  return resolved;
}

export interface ResolvedJudgeCompletion {
  complete: (prompt: string, options?: { signal?: AbortSignal }) => Promise<string>;
  secret: string;
  metadata: { provider: string; model: string };
}

/** judge 用的单次非流式补全：与 eval 变体同一套 provider 解析。 */
export async function resolveJudgeCompletion(
  providerInput: string,
  requestedModel?: string,
): Promise<ResolvedJudgeCompletion> {
  const registry = evalProviderRegistry();
  const resolved = await resolveEvalModelFromCatalogs(registry, providerInput, requestedModel);
  const completeFn = createCompleteFn(registry, resolved.account, "off");
  const model = applyEvalRouting(
    createModelResolver(resolved.account, { smart: resolved.modelId, fast: resolved.modelId }, registry)("smart"),
  );
  return {
    complete: async (prompt, options) => {
      const message = await completeFn(
        model,
        {
          messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
        },
        { signal: options?.signal },
      );
      return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
    },
    secret: accountCredential(resolved.account),
    metadata: { provider: accountProviderId(resolved.account), model: resolved.modelId },
  };
}
