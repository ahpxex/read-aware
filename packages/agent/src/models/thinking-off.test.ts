/**
 * `thinking: "off"` (one-shot requests, plugin llm 1.7) is only worth its name
 * if the request that leaves the app tells the provider not to think. This
 * drives the real registry and adapters through a host fetch and reads the
 * request bodies for catalogued reasoning models: Z.ai's chat format and
 * Gemini's generation config. A host-chosen model id (a plugin's declared
 * model choice) must resolve to its catalog entry for the same to hold.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { LlmAccount } from "./accounts";
import { parseCatalogModels } from "./catalog-data";
import { createCompleteFn } from "./complete";
import { buildProviderRegistry, setModelCatalogReader } from "./registry";
import { createAgentRuntime } from "../runtime/runtime";
import { createInMemoryDeps } from "../testing/fixtures";
import type { ThinkingLevel } from "./roles";
import type { AgentFetch } from "./transport";

const GLM = {
  id: "glm-5.3",
  name: "GLM-5.3",
  api: "openai-completions",
  provider: "zai",
  baseUrl: "https://api.z.ai/api/coding/paas/v4",
  reasoning: true,
  input: ["text"],
  cost: { input: 1, output: 3, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 32_000,
};

const GEMINI = {
  id: "gemini-2.5-flash",
  name: "Gemini 2.5 Flash",
  api: "google-generative-ai",
  provider: "google",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 0.3, output: 2.5, cacheRead: 0.03, cacheWrite: 0 },
  contextWindow: 1_048_576,
  maxTokens: 65_536,
};

function openAIStream(): Response {
  const chunk = { id: "c", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

function geminiStream(): Response {
  const chunk = {
    candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP", index: 0 }],
    usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 1, totalTokenCount: 9 },
  };
  return new Response(`data: ${JSON.stringify(chunk)}\r\n\r\n`, { headers: { "content-type": "text/event-stream" } });
}

async function bodySent(
  account: LlmAccount,
  entry: typeof GLM,
  thinking: ThinkingLevel,
  reply: () => Response,
): Promise<Record<string, unknown>> {
  const [model] = parseCatalogModels(entry.provider as never, [entry]);
  setModelCatalogReader((provider) => (provider === entry.provider ? [model!] : []));
  let body: Record<string, unknown> | undefined;
  const hostFetch: AgentFetch = async (input, init) => {
    const text = input instanceof Request ? await input.text() : typeof init?.body === "string" ? init.body : "";
    body = JSON.parse(text) as Record<string, unknown>;
    return reply();
  };
  const complete = createCompleteFn(buildProviderRegistry(), account, thinking, hostFetch);
  await complete(model as Model<Api>, { messages: [{ role: "user", content: "define gist", timestamp: 0 }] });
  if (!body) throw new Error("no request was sent");
  return body;
}

afterEach(() => setModelCatalogReader(() => []));

describe('thinking "off" reaches the provider', () => {
  test("Z.ai reasoning models are told to disable thinking", async () => {
    const account: LlmAccount = { kind: "api-key", provider: "zai", apiKey: "k" };
    expect((await bodySent(account, GLM, "off", openAIStream)).thinking).toEqual({ type: "disabled" });
    expect((await bodySent(account, GLM, "medium", openAIStream)).thinking).toMatchObject({ type: "enabled" });
  });

  test("Gemini reasoning models get a zero thinking budget", async () => {
    const account: LlmAccount = { kind: "api-key", provider: "google", apiKey: "k" };
    const off = (await bodySent(account, GEMINI, "off", geminiStream)) as { generationConfig?: object };
    expect(off.generationConfig).toMatchObject({ thinkingConfig: { thinkingBudget: 0 } });
    const medium = (await bodySent(account, GEMINI, "medium", geminiStream)) as { generationConfig?: object };
    expect(medium.generationConfig).not.toMatchObject({ thinkingConfig: { thinkingBudget: 0 } });
  });
});

describe("a host-chosen model id", () => {
  test("resolves to its catalog entry, so thinking off still reaches the provider", async () => {
    const [glm] = parseCatalogModels("zai", [GLM]);
    setModelCatalogReader((provider) => (provider === "zai" ? [glm!] : []));
    const bodies: Record<string, unknown>[] = [];
    const runtime = createAgentRuntime({
      deps: createInMemoryDeps().deps,
      account: { kind: "api-key", provider: "zai", apiKey: "k" },
      models: { smart: "glm-role", fast: "glm-role" },
      thinking: { smart: "medium", fast: "medium" },
      fetch: async (input, init) => {
        const text = input instanceof Request ? await input.text() : typeof init?.body === "string" ? init.body : "";
        bodies.push(JSON.parse(text) as Record<string, unknown>);
        return openAIStream();
      },
    });
    await runtime.ask({ prompt: "define gist", modelId: "glm-5.3", thinking: "off" });
    await runtime.ask({ prompt: "define gist", modelId: "glm-5.3" });
    expect(bodies.map((body) => [body.model, body.thinking])).toEqual([
      ["glm-5.3", { type: "disabled" }],
      ["glm-5.3", expect.objectContaining({ type: "enabled" })],
    ]);
  });
});
