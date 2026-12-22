import { actorCause, causalActor, eventCause } from "@/platform/domain-actor";
import { installFileGlobals, memoryStorage } from "@tests/helpers/file-globals";
import { onLocalKVCommit } from "@/platform/local-store";
import { onSecretCommit } from "@/platform/secret-store";
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";

const storage = new Map<string, string>();
installFileGlobals({ localStorage: memoryStorage(storage) });

import {
  DEFAULT_CUSTOM_OPENAI_API,
  LEGACY_CUSTOM_OPENAI_API,
  READAWARE_MODEL_IDS,
  THINKING_LEVELS,
} from "@read-aware/agent";
import {
  asStoredAIConfig,
  DEFAULT_MODELS,
  DEFAULT_THINKING_LEVEL,
  getStoredApiKey,
  getStoredProviderSettings,
  getAIConfig,
  SUBSCRIPTION_MODELS,
  saveAIConfig,
  clearAIConfig,
  encodeAIConfig,
  getPluginModel,
  pluginModelIds,
  savePluginModel,
} from "./ai-config";
import { hydrateSecrets, getSecret, setSecret, deleteSecret } from "@/platform/secret-store";

beforeAll(() => hydrateSecrets());
beforeEach(() => storage.clear());

test("read-only prerequisites resolve legacy credentials without migrating and report malformed config", () => {
  const legacy = getSecret("ai-api-key"),
    provider = getSecret("ai-api-key.openai");
  try {
    deleteSecret("ai-api-key.openai");
    setSecret("ai-api-key", "legacy-fixture");
    storage.set("read-aware-ai-config", JSON.stringify({ provider: "openai", model: "fixture" }));
    expect(getAIConfig({ migrateLegacy: false, strict: true })?.apiKey).toBe("legacy-fixture");
    expect(getSecret("ai-api-key")).toBe("legacy-fixture");
    expect(getSecret("ai-api-key.openai")).toBe("");
    storage.set("read-aware-ai-config", "{malformed");
    expect(() => getAIConfig({ migrateLegacy: false, strict: true })).toThrow();
    expect(getAIConfig()).toBeNull();
  } finally {
    if (legacy) setSecret("ai-api-key", legacy);
    else deleteSecret("ai-api-key");
    if (provider) setSecret("ai-api-key.openai", provider);
    else deleteSecret("ai-api-key.openai");
  }
});

describe("AI provider defaults", () => {
  test("links Fast to Smart and enables thinking for a new provider", () => {
    expect(getStoredProviderSettings("openai")).toMatchObject({
      model: DEFAULT_MODELS.openai,
      fastModel: DEFAULT_MODELS.openai,
      thinkingLevel: DEFAULT_THINKING_LEVEL,
      fastThinkingLevel: DEFAULT_THINKING_LEVEL,
    });
  });

  test("keeps legacy model tiers and their implicit Off thinking", () => {
    storage.set(
      "read-aware-ai-config",
      JSON.stringify({
        provider: "openai",
        model: "gpt-4o",
        fastModel: "gpt-4o-mini",
      }),
    );

    expect(getStoredProviderSettings("openai")).toMatchObject({
      model: "gpt-4o",
      fastModel: "gpt-4o-mini",
      thinkingLevel: "off",
      fastThinkingLevel: "off",
    });
  });

  test("persists an explicit thinking opt-out", () => {
    saveAIConfig({
      provider: "openai",
      apiKey: "",
      model: DEFAULT_MODELS.openai,
      thinkingLevel: "off",
      fastThinkingLevel: "off",
    });

    expect(getStoredProviderSettings("openai")).toMatchObject({
      fastModel: DEFAULT_MODELS.openai,
      thinkingLevel: "off",
      fastThinkingLevel: "off",
    });
  });

  test("keeps one thinking effort when Fast follows the primary model", () => {
    saveAIConfig({
      provider: "openai",
      apiKey: "",
      model: DEFAULT_MODELS.openai,
      thinkingLevel: "high",
      fastThinkingLevel: "off",
    });

    expect(getStoredProviderSettings("openai")).toMatchObject({
      model: DEFAULT_MODELS.openai,
      fastModel: DEFAULT_MODELS.openai,
      thinkingLevel: "high",
      fastThinkingLevel: "high",
    });
  });

  test("preserves two efforts for distinct model tiers", () => {
    saveAIConfig({
      provider: "openai",
      apiKey: "",
      model: DEFAULT_MODELS.openai,
      fastModel: "chosen-fast-model",
      thinkingLevel: "high",
      fastThinkingLevel: "low",
    });

    expect(getStoredProviderSettings("openai")).toMatchObject({
      model: DEFAULT_MODELS.openai,
      fastModel: "chosen-fast-model",
      thinkingLevel: "high",
      fastThinkingLevel: "low",
    });
  });

  test("defaults a new Custom provider to Chat Completions", () => {
    expect(getStoredProviderSettings("custom")).toMatchObject({
      customApi: DEFAULT_CUSTOM_OPENAI_API,
      customSupportsThinking: false,
    });
    expect(getStoredProviderSettings("custom").customMaxOutputTokens).toBeUndefined();
  });

  test("keeps legacy Custom providers on their previous Responses path", () => {
    storage.set(
      "read-aware-ai-config",
      JSON.stringify({
        provider: "custom",
        model: "gateway-model",
        customBaseUrl: "https://gateway.example/v1",
      }),
    );

    expect(getStoredProviderSettings("custom")).toMatchObject({
      model: "gateway-model",
      customBaseUrl: "https://gateway.example/v1",
      customApi: LEGACY_CUSTOM_OPENAI_API,
      customSupportsThinking: false,
    });
  });

  test("migrates a remembered Custom provider map to Responses", () => {
    storage.set(
      "read-aware-ai-config",
      JSON.stringify({
        provider: "openai",
        models: {
          custom: {
            model: "gateway-model",
            customBaseUrl: "https://gateway.example/v1",
          },
        },
      }),
    );

    expect(getStoredProviderSettings("custom").customApi).toBe(LEGACY_CUSTOM_OPENAI_API);
  });

  test("persists Custom compatibility controls", () => {
    saveAIConfig({
      provider: "custom",
      apiKey: "",
      model: "gateway-model",
      customBaseUrl: "https://gateway.example/v1/chat/completions/",
      customApi: "openai-responses",
      customSupportsThinking: true,
      customMaxOutputTokens: 4_096,
    });

    expect(getStoredProviderSettings("custom")).toMatchObject({
      model: "gateway-model",
      customBaseUrl: "https://gateway.example/v1",
      customApi: "openai-responses",
      customSupportsThinking: true,
      customMaxOutputTokens: 4_096,
    });
  });
});

describe("model selection contracts", () => {
  test("does not preselect BYO models from a bundled inventory", () => {
    for (const [provider, model] of Object.entries(DEFAULT_MODELS)) {
      if (provider !== "readaware") expect(model).toBe("");
    }
  });

  test("the readaware options mirror the subscription service contract", () => {
    expect(SUBSCRIPTION_MODELS.map((option) => option.value)).toEqual([...READAWARE_MODEL_IDS]);
  });

  test("keeps each provider's selected primary and fast model when switching", () => {
    saveAIConfig({ provider: "zai-coding-cn", apiKey: "", model: "glm-my-choice", fastModel: "glm-my-fast-choice" });
    saveAIConfig({ provider: "openai", apiKey: "", model: "my-openai-choice" });
    expect(getStoredProviderSettings("zai-coding-cn")).toMatchObject({
      model: "glm-my-choice",
      fastModel: "glm-my-fast-choice",
    });
  });
});

describe("OpenRouter routing preferences", () => {
  test("round-trips through save with slugs sanitized to lowercase", () => {
    saveAIConfig({
      provider: "openrouter",
      apiKey: "",
      model: "deepseek/deepseek-v4-flash",
      openRouterRouting: {
        sort: "throughput",
        order: ["  CoreWeave ", "DeepInfra", ""],
        allowFallbacks: false,
      },
    });
    expect(getStoredProviderSettings("openrouter").openRouterRouting).toEqual({
      sort: "throughput",
      order: ["coreweave", "deepinfra"],
      allowFallbacks: false,
    });
  });

  test("an empty preference normalizes away instead of persisting noise", () => {
    saveAIConfig({
      provider: "openrouter",
      apiKey: "",
      model: "deepseek/deepseek-v4-flash",
      openRouterRouting: { order: [], allowFallbacks: true },
    });
    expect(getStoredProviderSettings("openrouter").openRouterRouting).toBeUndefined();
  });

  test("non-OpenRouter providers never carry a routing preference", () => {
    saveAIConfig({
      provider: "deepseek",
      apiKey: "",
      model: "deepseek-v4-flash",
      openRouterRouting: { order: ["coreweave"] },
    });
    expect(getStoredProviderSettings("deepseek").openRouterRouting).toBeUndefined();
  });
});

test("configuration save and clear retain one cause across preferences and credential cleanup", () => {
  setSecret("ai-api-key", "old-fixture");
  const notices: object[] = [];
  const offKV = onLocalKVCommit((value) => notices.push(value));
  const offSecret = onSecretCommit((_key, _source, value) => notices.push(value));
  try {
    const saved = causalActor("user");
    saveAIConfig({ provider: "openai", model: "test", apiKey: "new-fixture" }, saved);
    expect(notices.length).toBeGreaterThanOrEqual(3);
    for (const notice of notices) expect(eventCause(notice)).toEqual(actorCause(saved));
    notices.length = 0;
    const cleared = causalActor("user");
    clearAIConfig(cleared);
    expect(notices.length).toBeGreaterThan(1);
    for (const notice of notices) expect(eventCause(notice)).toEqual(actorCause(cleared));
    expect(getSecret("ai-api-key.openai")).toBe("");
  } finally {
    offKV();
    offSecret();
  }
});

describe("plugin model picks", () => {
  test("belong to one provider and survive every other kind of save", () => {
    saveAIConfig({ provider: "openai", apiKey: "", model: "gpt-main" });
    savePluginModel("openai", "dictionary", "lookup", " gpt-quick ");
    savePluginModel("anthropic", "dictionary", "lookup", "claude-quick");
    expect(getPluginModel("openai", "dictionary", "lookup")).toBe("gpt-quick");
    expect(getPluginModel("zai", "dictionary", "lookup")).toBeUndefined();
    expect(pluginModelIds("openai")).toEqual(["gpt-quick"]);
    const before = getAIConfig();
    // Not part of the connection config, so its draft diffing is unaffected.
    expect(before).not.toHaveProperty("pluginModels");
    // The settings panel's own save shape, and the settings domain's re-encode.
    saveAIConfig({ provider: "openai", apiKey: "", model: "gpt-other", thinkingLevel: "low" });
    storage.set("read-aware-ai-config", encodeAIConfig(getAIConfig()!));
    saveAIConfig({ provider: "anthropic", apiKey: "", model: "claude-main" });
    expect(getPluginModel("openai", "dictionary", "lookup")).toBe("gpt-quick");
    expect(getPluginModel("anthropic", "dictionary", "lookup")).toBe("claude-quick");
  });

  test("a cleared pick follows the role again, and clearing the AI setup forgets them all", () => {
    saveAIConfig({ provider: "openai", apiKey: "", model: "gpt-main" });
    savePluginModel("openai", "dictionary", "lookup", "gpt-quick");
    savePluginModel("openai", "dictionary", "lookup", null);
    expect(getPluginModel("openai", "dictionary", "lookup")).toBeUndefined();
    expect(JSON.parse(storage.get("read-aware-ai-config")!).models.openai).not.toHaveProperty("pluginModels");
    savePluginModel("openai", "dictionary", "lookup", "gpt-quick");
    clearAIConfig();
    expect(getPluginModel("openai", "dictionary", "lookup")).toBeUndefined();
  });
});

describe("API key slots", () => {
  beforeEach(() => clearAIConfig());

  test("each provider keeps its own key across switches", () => {
    saveAIConfig({ provider: "deepseek", apiKey: "deepseek-key", model: "deepseek-chat" });
    saveAIConfig({ provider: "anthropic", apiKey: "anthropic-key", model: "claude-model" });
    // What the settings panel shows when the reader switches back and forth.
    expect(getStoredApiKey("deepseek")).toBe("deepseek-key");
    expect(getStoredApiKey("anthropic")).toBe("anthropic-key");
    expect(getAIConfig()?.apiKey).toBe("anthropic-key");
    saveAIConfig({ provider: "deepseek", apiKey: getStoredApiKey("deepseek"), model: "deepseek-chat" });
    expect(getAIConfig()).toMatchObject({ provider: "deepseek", apiKey: "deepseek-key" });
    expect(getStoredApiKey("anthropic")).toBe("anthropic-key");
    // Saving one provider without a key forgets only that provider's key.
    saveAIConfig({ provider: "openai", apiKey: "", model: "gpt" });
    expect(getStoredApiKey("deepseek")).toBe("deepseek-key");
    expect(getStoredApiKey("anthropic")).toBe("anthropic-key");
  });

  test("the single-slot key moves into its provider's slot once and is not offered to another provider", async () => {
    storage.set("read-aware-ai-config", JSON.stringify({ provider: "deepseek", model: "deepseek-chat" }));
    setSecret("ai-api-key", "single-slot-key");
    expect(getAIConfig()?.apiKey).toBe("single-slot-key");
    expect(getSecret("ai-api-key.deepseek")).toBe("single-slot-key");
    // The old slot goes once the copy is saved (see ai-config.native.test.ts).
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getSecret("ai-api-key")).toBe("");
    expect(getStoredApiKey("anthropic")).toBe("");
    saveAIConfig({ provider: "anthropic", apiKey: "", model: "claude-model" });
    expect(getAIConfig()?.apiKey).toBe("");
  });

  test("clear empties every provider's slot", () => {
    saveAIConfig({ provider: "deepseek", apiKey: "deepseek-key", model: "deepseek-chat" });
    saveAIConfig({ provider: "anthropic", apiKey: "anthropic-key", model: "claude-model" });
    setSecret("ai-api-key", "single-slot-key");
    clearAIConfig();
    expect(getStoredApiKey("deepseek")).toBe("");
    expect(getStoredApiKey("anthropic")).toBe("");
    expect(getSecret("ai-api-key")).toBe("");
    expect(getAIConfig()).toBeNull();
  });
});

test("asStoredAIConfig is what reading a saved configuration gives back", () => {
  const configs = [
    {
      provider: "openrouter" as const,
      apiKey: "or-fixture",
      model: "smart",
      fastModel: "smart",
      thinkingLevel: "low" as const,
      openRouterRouting: { order: [" CoreWeave ", "", "deepinfra"], allowFallbacks: false },
    },
    {
      provider: "custom" as const,
      apiKey: "",
      model: "local",
      fastModel: "quick",
      customBaseUrl: "https://llm.example/v1/chat/completions",
      customMaxOutputTokens: 512.7,
    },
  ];
  for (const config of configs) {
    saveAIConfig(config);
    expect(asStoredAIConfig(config)).toEqual(getAIConfig({ migrateLegacy: false })!);
  }
});

describe("a stored connection this build cannot take as it is", () => {
  const stored = (provider: string, settings: object) => {
    storage.set("read-aware-ai-config", JSON.stringify({ provider, models: { [provider]: settings } }));
    return getStoredProviderSettings(provider as "openai");
  };

  test("an effort is one of the levels this build knows, else thinking stays off for a configured provider", () => {
    for (const thinkingLevel of THINKING_LEVELS) {
      const settings = stored("openai", {
        model: "m",
        fastModel: "f",
        thinkingLevel,
        fastThinkingLevel: thinkingLevel,
      });
      expect(settings).toMatchObject({ thinkingLevel, fastThinkingLevel: thinkingLevel });
    }
    for (const junk of ["extreme", "", null, 3, {}])
      expect(
        stored("openai", { model: "m", fastModel: "f", thinkingLevel: junk, fastThinkingLevel: junk }),
      ).toMatchObject({ model: "m", fastModel: "f", thinkingLevel: "off", fastThinkingLevel: "off" });
  });

  test("an output limit is a positive whole number, else the endpoint decides", () => {
    const limit = (customMaxOutputTokens: unknown) =>
      stored("custom", { model: "m", customMaxOutputTokens }).customMaxOutputTokens;
    expect(limit(1)).toBe(1);
    expect(limit(4096.9)).toBe(4096);
    for (const junk of [0, -1, "4096", null]) expect(limit(junk)).toBeUndefined();
  });

  test("a routing preference keeps a known order of sorting and up to eight upstreams", () => {
    const routing = (openRouterRouting: unknown) =>
      stored("openrouter", { model: "m", openRouterRouting }).openRouterRouting;
    for (const sort of ["price", "throughput", "latency"] as const)
      expect(routing({ sort })).toEqual({ sort, allowFallbacks: true });
    expect(routing({ sort: "fastest" })).toBeUndefined();
    const upstreams = Array.from({ length: 9 }, (_, index) => `up${index}`);
    expect(routing({ order: upstreams })).toEqual({ order: upstreams.slice(0, 8), allowFallbacks: true });
    for (const allowFallbacks of [undefined, true, "no"])
      expect(routing({ sort: "price", allowFallbacks })!.allowFallbacks).toBe(true);
    expect(routing({ sort: "price", allowFallbacks: false })!.allowFallbacks).toBe(false);
    for (const junk of ["price", 3, null, [], { order: "up0" }, { order: [" "] }])
      expect(routing(junk)).toBeUndefined();
  });

  test("a plugin's pick is a model id of at most 256 characters", () => {
    const pick = (modelId: unknown) => {
      stored("openai", { model: "m", pluginModels: { dictionary: { lookup: modelId } } });
      return getPluginModel("openai", "dictionary", "lookup");
    };
    expect(pick("m".repeat(256))).toBe("m".repeat(256));
    for (const junk of ["m".repeat(257), " ", 3, null]) expect(pick(junk)).toBeUndefined();
    savePluginModel("openai", "dictionary", "lookup", "m".repeat(300));
    expect(getPluginModel("openai", "dictionary", "lookup")).toBe("m".repeat(256));
  });

  test("no record, or one that is not a record, is no configuration", () => {
    for (const raw of ["{", "null", "[]", "3", "{}"]) {
      storage.set("read-aware-ai-config", raw);
      expect(getAIConfig()).toBeNull();
    }
    for (const raw of ["{", "null", "[]", "3"]) {
      storage.set("read-aware-ai-config", raw);
      expect(() => getAIConfig({ strict: true })).toThrow();
    }
  });
});
