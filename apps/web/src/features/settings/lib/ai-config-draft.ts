/**
 * The AI settings form as one value: the fields as the reader edits them
 * (text stays text until it is saved), and the pure conversions between that
 * draft and the stored `AIConfig`.
 */
import { DEFAULT_CUSTOM_OPENAI_API, type CustomOpenAIApi } from "@read-aware/agent";
import {
  DEFAULT_MODELS,
  DEFAULT_THINKING_LEVEL,
  type AIConfig,
  type AIProvider,
  type ThinkingLevel,
} from "@/features/ai/lib/ai-config";

export type AIConfigDraft = {
  provider: AIProvider;
  apiKey: string;
  model: string;
  fastModel: string;
  useSeparateFastModel: boolean;
  thinkingLevel: ThinkingLevel;
  fastThinkingLevel: ThinkingLevel;
  customBaseUrl: string;
  customApi: CustomOpenAIApi;
  customSupportsThinking: boolean;
  /** As typed; see {@link parsePositiveInteger}. */
  customMaxOutputTokens: string;
  /** "" is OpenRouter's default ordering. */
  openRouterSort: string;
  /** Comma-separated upstream slugs, as typed. */
  openRouterOrder: string;
  openRouterAllowFallbacks: boolean;
};

/** A form with nothing saved yet, or just cleared, for `provider`. */
export function emptyAIConfigDraft(provider: AIProvider): AIConfigDraft {
  const model = DEFAULT_MODELS[provider];
  return {
    provider,
    apiKey: "",
    model,
    fastModel: model,
    useSeparateFastModel: false,
    thinkingLevel: DEFAULT_THINKING_LEVEL,
    fastThinkingLevel: DEFAULT_THINKING_LEVEL,
    customBaseUrl: "",
    customApi: DEFAULT_CUSTOM_OPENAI_API,
    customSupportsThinking: false,
    customMaxOutputTokens: "",
    openRouterSort: "",
    openRouterOrder: "",
    openRouterAllowFallbacks: true,
  };
}

/** The form showing a stored configuration; no configuration is OpenAI's empty form. */
export function aiConfigDraft(config: AIConfig | null): AIConfigDraft {
  if (!config) return emptyAIConfigDraft("openai");
  const model = config.model ?? DEFAULT_MODELS[config.provider];
  const fastModel = config.fastModel || model;
  const useSeparateFastModel = fastModel !== model;
  const thinkingLevel = config.thinkingLevel ?? DEFAULT_THINKING_LEVEL;
  return {
    provider: config.provider,
    apiKey: config.apiKey ?? "",
    model,
    fastModel,
    useSeparateFastModel,
    thinkingLevel,
    fastThinkingLevel: useSeparateFastModel ? (config.fastThinkingLevel ?? DEFAULT_THINKING_LEVEL) : thinkingLevel,
    customBaseUrl: config.customBaseUrl ?? "",
    customApi: config.customApi ?? DEFAULT_CUSTOM_OPENAI_API,
    customSupportsThinking: Boolean(config.customSupportsThinking),
    customMaxOutputTokens: config.customMaxOutputTokens ? String(config.customMaxOutputTokens) : "",
    openRouterSort: config.openRouterRouting?.sort ?? "",
    openRouterOrder: (config.openRouterRouting?.order ?? []).join(", "),
    openRouterAllowFallbacks: config.openRouterRouting?.allowFallbacks !== false,
  };
}

export function parsePositiveInteger(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** Fields the form must not save as they stand. */
export function aiConfigDraftProblems(draft: AIConfigDraft): {
  invalidCustomMaxOutputTokens: boolean;
  invalidSeparateFastModel: boolean;
} {
  return {
    invalidCustomMaxOutputTokens:
      draft.provider === "custom" &&
      Boolean(draft.customMaxOutputTokens.trim()) &&
      parsePositiveInteger(draft.customMaxOutputTokens) === undefined,
    invalidSeparateFastModel:
      draft.useSeparateFastModel && (!draft.fastModel.trim() || draft.fastModel.trim() === draft.model.trim()),
  };
}

/** The configuration the form saves and tests. */
export function aiConfigFromDraft(draft: AIConfigDraft): AIConfig {
  const { provider, useSeparateFastModel } = draft;
  const sort = draft.openRouterSort;
  return {
    provider,
    apiKey: draft.apiKey.trim(),
    model: draft.model.trim(),
    fastModel: useSeparateFastModel ? draft.fastModel.trim() || undefined : undefined,
    thinkingLevel: draft.thinkingLevel,
    fastThinkingLevel: useSeparateFastModel ? draft.fastThinkingLevel : draft.thinkingLevel,
    customBaseUrl: provider === "custom" ? draft.customBaseUrl.trim() : undefined,
    customApi: provider === "custom" ? draft.customApi : undefined,
    customSupportsThinking: provider === "custom" ? draft.customSupportsThinking : undefined,
    customMaxOutputTokens: provider === "custom" ? parsePositiveInteger(draft.customMaxOutputTokens) : undefined,
    openRouterRouting:
      provider === "openrouter"
        ? {
            sort: sort === "price" || sort === "throughput" || sort === "latency" ? sort : undefined,
            order: draft.openRouterOrder
              .split(",")
              .map((slug) => slug.trim())
              .filter(Boolean),
            allowFallbacks: draft.openRouterAllowFallbacks,
          }
        : undefined,
  };
}

/**
 * The draft once the stored configuration moved from `known` (what the draft
 * last agreed with) to `next`: a save the store refused, a sync pull, the
 * `ra` CLI. A field the store changed takes the stored value and the reader's
 * other edits stay; another stored provider replaces the form outright.
 */
export function mergeStoredAIConfig(
  draft: AIConfigDraft,
  known: AIConfig | null,
  next: AIConfig | null,
): AIConfigDraft {
  const before = aiConfigDraft(known);
  const after = aiConfigDraft(next);
  if (after.provider !== before.provider) return after;
  // The reader has switched to a provider the store has not saved yet: the
  // change is to the provider being left, which switching back reads afresh.
  if (draft.provider !== before.provider) return draft;
  const changed = Object.entries(after).filter(([field, value]) => before[field as keyof AIConfigDraft] !== value);
  return changed.length ? { ...draft, ...(Object.fromEntries(changed) as Partial<AIConfigDraft>) } : draft;
}
