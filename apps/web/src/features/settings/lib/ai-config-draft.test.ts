import { expect, test } from "bun:test";
import { DEFAULT_MODELS, DEFAULT_THINKING_LEVEL, type AIConfig } from "@/features/ai/lib/ai-config";
import {
  aiConfigDraft,
  aiConfigDraftProblems,
  aiConfigFromDraft,
  emptyAIConfigDraft,
  mergeStoredAIConfig,
} from "./ai-config-draft";

test("a stored configuration comes back unchanged from the form that shows it", () => {
  const custom: AIConfig = {
    provider: "custom",
    apiKey: "key",
    model: "smart",
    fastModel: "quick",
    thinkingLevel: "high",
    fastThinkingLevel: "low",
    customBaseUrl: "https://llm.example/v1",
    customApi: "openai-responses",
    customSupportsThinking: true,
    customMaxOutputTokens: 4096,
    openRouterRouting: undefined,
  };
  expect(aiConfigFromDraft(aiConfigDraft(custom))).toEqual(custom);

  const openRouter: AIConfig = {
    provider: "openrouter",
    apiKey: "key",
    model: "smart",
    fastModel: undefined,
    thinkingLevel: "off",
    fastThinkingLevel: "off",
    customBaseUrl: undefined,
    customApi: undefined,
    customSupportsThinking: undefined,
    customMaxOutputTokens: undefined,
    openRouterRouting: { sort: "price", order: ["coreweave", "deepinfra"], allowFallbacks: false },
  };
  expect(aiConfigFromDraft(aiConfigDraft(openRouter))).toEqual(openRouter);
});

test("one model for both tiers shares its effort, and no configuration is an empty OpenAI form", () => {
  const draft = aiConfigDraft({ provider: "anthropic", apiKey: "", model: "m", fastModel: "m", thinkingLevel: "low" });
  expect(draft).toMatchObject({ useSeparateFastModel: false, fastModel: "m", fastThinkingLevel: "low" });
  expect(aiConfigDraft(null)).toEqual(emptyAIConfigDraft("openai"));
  expect(emptyAIConfigDraft("readaware")).toMatchObject({
    model: DEFAULT_MODELS.readaware,
    thinkingLevel: DEFAULT_THINKING_LEVEL,
  });
});

test("the form holds back an unreadable output limit and a fast model that is not separate", () => {
  const custom = emptyAIConfigDraft("custom");
  expect(aiConfigDraftProblems({ ...custom, customMaxOutputTokens: "1.5" }).invalidCustomMaxOutputTokens).toBe(true);
  expect(aiConfigDraftProblems({ ...custom, customMaxOutputTokens: " " }).invalidCustomMaxOutputTokens).toBe(false);
  // Only Custom has an output limit.
  expect(
    aiConfigDraftProblems({ ...emptyAIConfigDraft("openai"), customMaxOutputTokens: "x" }).invalidCustomMaxOutputTokens,
  ).toBe(false);
  const separate = { ...custom, model: "m", useSeparateFastModel: true };
  expect(aiConfigDraftProblems({ ...separate, fastModel: " m " }).invalidSeparateFastModel).toBe(true);
  expect(aiConfigDraftProblems({ ...separate, fastModel: "" }).invalidSeparateFastModel).toBe(true);
  expect(aiConfigDraftProblems({ ...separate, fastModel: "f" }).invalidSeparateFastModel).toBe(false);
});

test("a stored change lands on the fields it changed and leaves the reader's other edits", () => {
  const known: AIConfig = { provider: "custom", apiKey: "", model: "one", customBaseUrl: "https://a.example/v1" };
  const draft = { ...aiConfigDraft(known), customBaseUrl: "https://typed.example/v1" };

  expect(mergeStoredAIConfig(draft, known, { ...known, model: "two" })).toEqual({
    ...draft,
    model: "two",
    fastModel: "two",
  });
  // Nothing changed in the store: the draft is kept as it is.
  expect(mergeStoredAIConfig(draft, known, { ...known })).toBe(draft);
  // Another stored provider replaces the form.
  const other: AIConfig = { provider: "anthropic", apiKey: "k", model: "claude" };
  expect(mergeStoredAIConfig(draft, known, other)).toEqual(aiConfigDraft(other));
  // A form already switched away keeps its provider while the old one changes.
  const switched = aiConfigDraft({ provider: "openai", apiKey: "", model: "gpt" });
  expect(mergeStoredAIConfig(switched, known, { ...known, model: "two" })).toBe(switched);
});
