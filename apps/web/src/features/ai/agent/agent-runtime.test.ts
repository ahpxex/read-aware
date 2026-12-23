/**
 * What reaches the provider when the reader has AI set up: the runtime built
 * from the saved configuration, up to the request the shell's HTTP client is
 * asked to make. OpenRouter's upstream choice goes with OpenRouter requests
 * only, and an incomplete setup makes no runtime at all.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { localKV } from "@/platform/local-store";
import { hydrateSecrets, setSecretAsync } from "@/platform/secret-store";
import { AI_CONFIG_KEY, saveAIConfig, type OpenRouterRoutingConfig } from "../lib/ai-config";
import { getAgentRuntime } from "./agent-runtime";
import { createPiChatTransport } from "./pi-chat-transport";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  let rid = 0;
  app.native
    .answer("ai_chat_load", [])
    .answer("secret_keys", [])
    .answer("secret_set", null)
    .answer("secret_delete", null)
    .answer("set_kv", null)
    .answer("delete_kv", null)
    // What the agent reads before it asks the model: an empty profile, library and memory.
    .answer("profile_initialize", { migrated: false, snapshot: { summary: null, revision: "profile" } })
    .answer("profile_context", { profile: { summary: null, revision: "profile" }, derived: null, sourceConditions: [] })
    .answer("library_load", [])
    .answer("library_counts", { books: 0, collections: {} })
    .answer("reading_time_load", { totals: [], daily: [], hourly: [] })
    .answer("memories_page", { items: [], offset: 0, nextOffset: null, total: 0, revision: "memories" })
    // The provider refuses every request: only what it was asked matters here.
    .answer("plugin:http|fetch", () => ++rid)
    .answer("plugin:http|fetch_send", ({ rid: request }: { rid: number }) => ({
      status: 401,
      statusText: "",
      url: "https://provider.example/",
      headers: [],
      rid: request,
    }))
    .answer("plugin:http|fetch_read_body", [1])
    .answer("plugin:http|fetch_cancel_body", null)
    .answer("plugin:http|fetch_cancel", null);
  await hydrateSecrets();
});
afterEach(async () => {
  // Module state outlives the test: take the credentials and configuration away again.
  for (const provider of ["openrouter", "openai"]) await setSecretAsync(`ai-api-key.${provider}`, "");
  await localKV.removeItemAsync(AI_CONFIG_KEY);
  await app.cleanup();
});

let thread = 0;
/** Asks one question with the saved configuration and returns the body the provider was sent. */
async function requestBody(): Promise<Record<string, unknown>> {
  const id = `thread-runtime-${++thread}`;
  const turn = createPiChatTransport().sendTurn({
    bookId: id,
    bookTitle: "",
    history: [],
    message: { id: "q", role: "user", content: "Hello", createdAt: "2026-12-20T09:00:00.000Z" },
    thread: "global",
  });
  await expect(Array.fromAsync(turn)).rejects.toMatchObject({ code: expect.stringContaining("ai/") });
  const [first] = app.native.callsTo("plugin:http|fetch") as Array<{ clientConfig: { data: number[] } }>;
  return JSON.parse(new TextDecoder().decode(new Uint8Array(first!.clientConfig.data)));
}
const openRouter = (openRouterRouting?: OpenRouterRoutingConfig) =>
  saveAIConfig({ provider: "openrouter", apiKey: "sk-or-test", model: "openai/gpt-4o-mini", openRouterRouting });

test("the reader's upstream order goes with the request, and other upstreams may still step in", async () => {
  openRouter({ order: ["azure", "openai"] });
  expect((await requestBody()).provider).toEqual({ order: ["azure", "openai"], allow_fallbacks: true });
});

test("keeping to the chosen upstreams, and a sort without an order, are sent as chosen", async () => {
  openRouter({ sort: "price", allowFallbacks: false });
  expect((await requestBody()).provider).toEqual({ sort: "price", allow_fallbacks: false });
});

test("without an upstream preference the request states none", async () => {
  openRouter();
  expect(await requestBody()).not.toHaveProperty("provider");
});

test("another provider's request never carries OpenRouter's preference", async () => {
  openRouter({ order: ["azure"] });
  saveAIConfig({
    provider: "openai",
    apiKey: "sk-test",
    model: "gpt-4o-mini",
    openRouterRouting: { order: ["azure"] },
  });
  expect(await requestBody()).not.toHaveProperty("provider");
});

test("there is a runtime only with a model and a key, and it is kept until the setup changes", () => {
  expect(getAgentRuntime()).toBeNull();
  saveAIConfig({ provider: "openai", apiKey: "sk-test", model: "  " });
  expect(getAgentRuntime()).toBeNull();
  saveAIConfig({ provider: "openai", apiKey: "  ", model: "gpt-4o-mini" });
  expect(getAgentRuntime()).toBeNull();
  saveAIConfig({ provider: "openai", apiKey: "sk-test", model: "gpt-4o-mini" });
  const runtime = getAgentRuntime();
  expect(runtime).not.toBeNull();
  expect(getAgentRuntime()).toBe(runtime);
  saveAIConfig({ provider: "openai", apiKey: "sk-test", model: "gpt-4o" });
  expect(getAgentRuntime()).not.toBe(runtime);
});
