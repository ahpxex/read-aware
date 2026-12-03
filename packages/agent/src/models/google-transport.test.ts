/**
 * The desktop shell sends every model request through its own HTTP transport
 * (`AgentFetch`). pi-ai's Google adapter refused any non-global fetch until
 * 1.6.0 ("Custom fetch is not supported by the Google Generative AI adapter"),
 * so Google AI Studio keys failed before a request left the app. This drives
 * the real registry and adapter with a host fetch and checks the request
 * actually goes out through it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { parseCatalogModels } from "./catalog-data";
import { setModelCatalogReader } from "./registry";
import { testLlmConnection } from "./test-connection";
import { fetchInputUrl, type AgentFetch } from "./transport";

// An entry as pi.dev's live catalog serves it for the `google` provider.
const GEMINI_FLASH = {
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

function geminiStream(text: string): Response {
  const chunk = {
    candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP", index: 0 }],
    usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 1, totalTokenCount: 9 },
    modelVersion: GEMINI_FLASH.id,
  };
  return new Response(`data: ${JSON.stringify(chunk)}\r\n\r\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

afterEach(() => setModelCatalogReader(() => []));

describe("Google Generative AI through the host transport", () => {
  test("an AI Studio key reaches generativelanguage.googleapis.com via the injected fetch", async () => {
    setModelCatalogReader((provider) => (provider === "google" ? parseCatalogModels("google", [GEMINI_FLASH]) : []));
    const requests: { url: URL; apiKey: string | null }[] = [];
    const hostFetch: AgentFetch = async (input, init) => {
      const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
      requests.push({ url: new URL(fetchInputUrl(input)), apiKey: headers.get("x-goog-api-key") });
      return geminiStream("ok");
    };

    const reply = await testLlmConnection(
      { kind: "api-key", provider: "google", apiKey: "aistudio-key" },
      GEMINI_FLASH.id,
      { fetch: hostFetch },
    );

    expect(reply).toBe("ok");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url.origin).toBe("https://generativelanguage.googleapis.com");
    expect(requests[0]?.url.pathname).toBe(`/v1beta/models/${GEMINI_FLASH.id}:streamGenerateContent`);
    expect(requests[0]?.apiKey).toBe("aistudio-key");
  });
});
