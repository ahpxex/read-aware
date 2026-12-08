import { buildProviderRegistry, type KnownProviderId, type ProviderRegistry } from "./registry";
import type { ResolveModel } from "./roles";
import { PROVIDER_DEFINITIONS } from "./provider-definitions";
import { AppError, ERR_AI_NOT_CONFIGURED } from "@read-aware/core";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  createCustomOpenAIModel,
  CUSTOM_OPENAI_PROVIDER_ID,
  registerCustomOpenAIProvider,
  type CustomOpenAIApi,
  type CustomOpenAIProviderConfig,
} from "./custom-openai";

/**
 * LLM 账户：一行配置怎么认证（doc §8）。
 * BYOK（api-key）与 ReadAware 订阅（readaware，中继代理）已落地；
 * 目标形态还剩 `oauth`（第三方订阅）一种 kind。
 */
export interface ApiKeyAccount {
  kind: "api-key";
  provider: KnownProviderId;
  apiKey: string;
}

export interface CustomOpenAIAccount {
  kind: "api-key";
  provider: typeof CUSTOM_OPENAI_PROVIDER_ID;
  apiKey: string;
  baseUrl: string;
  api: CustomOpenAIApi;
  supportsThinking?: boolean;
  /** Undefined leaves the wire-level output limit to the upstream. */
  maxOutputTokens?: number;
}

/**
 * ReadAware 订阅：模型跑在中继的计量代理后面（relay `/v1/ai`，OpenAI 兼容），
 * 认证就是同步会话——所以它在实现上骑在 custom-openai 机制上，session 落在
 * apiKey 的槽位（OpenAI 兼容的 `Authorization: Bearer` 恰好就是 relay 的会话头）。
 */
export interface ReadAwareAccount {
  kind: "readaware";
  /** 中继代理基址，例如 `https://relay.readaware.app/v1/ai`。 */
  baseUrl: string;
  /** 同步会话 token —— 代理的 bearer 凭据。 */
  session: string;
}

export type LlmAccount = ApiKeyAccount | CustomOpenAIAccount | ReadAwareAccount;

export function isCustomOpenAIAccount(account: LlmAccount): account is CustomOpenAIAccount {
  return account.kind === "api-key" && account.provider === CUSTOM_OPENAI_PROVIDER_ID;
}

/** 账户随请求携带的凭据（readaware = 同步会话 token）——一样是秘密，一样要脱敏。 */
export function accountCredential(account: LlmAccount): string {
  return account.kind === "readaware" ? account.session : account.apiKey;
}

/** 遥测/展示用的 provider 标识；readaware 以自身为名，不冒充上游。 */
export function accountProviderId(account: LlmAccount): string {
  return account.kind === "readaware" ? "readaware" : account.provider;
}

/** 订阅目录与默认档：与 relay 的 aiModels 目录同步演进(apps/relay/src/ai-proxy.ts)。 */
export const READAWARE_MODEL_IDS = ["deepseek-v4-flash", "deepseek-v4-pro"] as const;
export const DEFAULT_READAWARE_MODEL = READAWARE_MODEL_IDS[0];

/** 两档模型的具体 id，由账户配置决定（Settings → AI 可覆盖）。 */
export interface RoleModels {
  smart: string;
  fast: string;
}

/** Resolves a model id of the active account to the model a request is sent with. */
export type ModelLookup = (id: string) => Model<Api>;

/** The OpenAI-compatible endpoint a custom or subscription account rides on. */
function compatibleEndpoint(account: LlmAccount): Omit<CustomOpenAIProviderConfig, "modelIds"> | null {
  if (isCustomOpenAIAccount(account)) {
    return {
      baseUrl: account.baseUrl,
      api: account.api,
      supportsThinking: account.supportsThinking,
      maxOutputTokens: account.maxOutputTokens,
    };
  }
  // The relay proxy is OpenAI-compatible, so the subscription reuses the
  // custom provider wholesale. Thinking stays off at the wire level: the
  // upstream models decide their own reasoning; the proxy's catalog is the
  // authority on what resolves. Output caps live on the proxy, not here.
  if (account.kind === "readaware")
    return { baseUrl: account.baseUrl, api: "openai-completions", supportsThinking: false };
  return null;
}

/**
 * Any model id of the account, not only the two role models: a host feature
 * with its own model choice (a plugin's declared choice) sends through the same
 * account. Catalogued ids resolve to their catalog entry, so the request knows
 * whether the model reasons; an id outside the catalog keeps its identity and
 * provider route, never another model's capabilities. `registered` names the
 * ids an OpenAI-compatible endpoint lists as its models.
 */
export function createModelLookup(
  account: LlmAccount,
  registered: readonly string[],
  sharedRegistry?: ProviderRegistry,
): ModelLookup {
  const registry = sharedRegistry ?? buildProviderRegistry();
  const endpoint = compatibleEndpoint(account);
  if (endpoint) {
    const modelIds = account.kind === "readaware" ? [...registered, ...READAWARE_MODEL_IDS] : registered;
    registerCustomOpenAIProvider(registry, { ...endpoint, modelIds: [...new Set(modelIds)] });
  }
  const providerId = endpoint ? CUSTOM_OPENAI_PROVIDER_ID : (account as ApiKeyAccount).provider;
  return (id) => {
    if (!id.trim()) throw new AppError(ERR_AI_NOT_CONFIGURED, "No model selected");
    const model = registry.getModel(providerId, id);
    if (model) return model;
    // The endpoint is the authority on its ids; dispatch needs only the provider.
    if (endpoint) return createCustomOpenAIModel(id, endpoint);
    const definition = PROVIDER_DEFINITIONS[providerId as KnownProviderId];
    return {
      id,
      name: id,
      provider: providerId,
      api: definition.api,
      baseUrl: definition.baseUrl,
      reasoning: false,
      input: ["text"],
      contextWindow: 128_000,
      maxTokens: 8_192,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
  };
}

/**
 * 把「档位 → 具体模型」的解析收在一处。
 * Unknown IDs retain their identity and provider route, never another model's capabilities.
 */
export function createModelResolver(
  account: LlmAccount,
  roles: RoleModels,
  sharedRegistry?: ProviderRegistry,
): ResolveModel {
  const lookup = createModelLookup(account, [roles.smart, roles.fast], sharedRegistry);
  return (role) => lookup(roles[role]);
}
