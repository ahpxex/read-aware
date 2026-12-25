import { expect, test } from "bun:test";
import { createModelResolver } from "../models/accounts";
import {
  applyEvalRouting,
  EVAL_DEFAULT_PROVIDER,
  evalProviderRegistry,
  includeRemoteCatalogModel,
  resolveEvalModel,
} from "./model-config";

test("fixed OpenRouter eval snapshot fits preferred endpoint completion capacity", () => {
  const model = {
    provider: "openrouter",
    id: "deepseek/deepseek-v4-flash-0731",
    maxTokens: 943_718,
    contextWindow: 1_048_576,
    compat: { supportsReasoningEffort: true },
  };
  const routed = applyEvalRouting(model);
  expect(routed.maxTokens).toBe(131_072);
  // Actual failed input from the diagnostic run now fits both preferred endpoints.
  expect(118_077 + routed.maxTokens).toBeLessThan(262_144);
  expect(routed.compat).toMatchObject({
    supportsReasoningEffort: true,
    openRouterRouting: { order: ["baidu", "coreweave"], allow_fallbacks: true },
  });
  expect(model.maxTokens).toBe(943_718);
  expect(applyEvalRouting({ ...model, maxTokens: 8_192 }).maxTokens).toBe(8_192);
  expect(applyEvalRouting({ ...model, id: "another-model" }).maxTokens).toBe(943_718);
  const other = { ...model, provider: "deepseek" };
  expect(applyEvalRouting(other)).toBe(other);
});

test("an eval with no provider named runs DeepSeek's own flash model", () => {
  const previous = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test-key";
  try {
    const resolved = resolveEvalModel(evalProviderRegistry(), EVAL_DEFAULT_PROVIDER);
    expect(EVAL_DEFAULT_PROVIDER).toBe("deepseek");
    expect(resolved.modelId).toBe("deepseek-flash");
    expect(resolved.account).toEqual({ kind: "api-key", provider: "deepseek", apiKey: "test-key" });
    // A named model is passed through untouched.
    expect(resolveEvalModel(evalProviderRegistry(), "deepseek", "deepseek-v4-pro").modelId).toBe("deepseek-v4-pro");
  } finally {
    if (previous === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = previous;
  }
});

// An invented id: a real one stops being remote-only once a pi release bundles it.
const remoteOnly = {
  id: "example/remote-only-model",
  name: "Remote-only Model",
  api: "anthropic-messages",
  baseUrl: "https://ai-gateway.vercel.sh",
  provider: "vercel-ai-gateway",
  reasoning: true,
  input: ["text", "image"],
  compat: { allowEmptySignature: true },
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1_048_576,
  maxTokens: 1_048_576,
};

test("a model only the remote catalog knows takes the descriptor the app would use", async () => {
  const registry = evalProviderRegistry();
  expect(registry.getModel("vercel-ai-gateway", remoteOnly.id)).toBeUndefined();
  const requested: string[] = [];
  await includeRemoteCatalogModel(registry, "vercel-ai-gateway", remoteOnly.id, async (url) => {
    requested.push(url);
    return Response.json([remoteOnly]);
  });
  expect(requested).toEqual(["https://pi.dev/api/models/providers/vercel-ai-gateway"]);
  const account = { kind: "api-key", provider: "vercel-ai-gateway", apiKey: "test" } as const;
  const resolved = createModelResolver(account, { smart: remoteOnly.id, fast: remoteOnly.id }, registry)("smart");
  expect(resolved).toMatchObject({
    id: remoteOnly.id,
    reasoning: true,
    maxTokens: 1_048_576,
    input: ["text", "image"],
  });
  // The bundled inventory is kept alongside it.
  expect(registry.getModels("vercel-ai-gateway").length).toBeGreaterThan(1);
});

test("a bundled model keeps its bundled descriptor and never reaches the network", async () => {
  const registry = evalProviderRegistry();
  const bundled = registry.getModel("deepseek", "deepseek-flash");
  expect(bundled).toBeDefined();
  await includeRemoteCatalogModel(registry, "deepseek", "deepseek-flash", async () => {
    throw new Error("unexpected catalog request");
  });
  expect(registry.getModel("deepseek", "deepseek-flash")).toBe(bundled);
});

test("an id neither catalog knows keeps the pass-through", async () => {
  const registry = evalProviderRegistry();
  await includeRemoteCatalogModel(registry, "vercel-ai-gateway", "meta/not-listed", async () =>
    Response.json([remoteOnly]),
  );
  expect(registry.getModel("vercel-ai-gateway", "meta/not-listed")).toBeUndefined();
});
