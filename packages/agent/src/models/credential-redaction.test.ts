import { describe, expect, test } from "bun:test";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { ERR_AI_AUTH } from "@read-aware/core";
import type { LlmAccount } from "./accounts";
import { createCompleteFn, createStreamFn } from "./complete";
import { redactCredentials } from "./credential-redaction";
import { classifyModelFailure } from "./failure";
import { buildProviderRegistry, type ProviderRegistry } from "./registry";
import { testLlmConnection } from "./test-connection";

const KEY = "sk-proj-Zq7vXr3LmN9pK2wB8tY4uH6jE1cA5dF0gS";

describe("redactCredentials", () => {
  test("takes out the whole key, a partly masked echo of it and authentication header values", () => {
    const text = [
      `Incorrect API key provided: ${KEY}.`,
      "Incorrect API key provided: sk-proj-Zq7v**********************F0gS.",
      `Received key ${KEY.slice(10, 30)} for this project`,
      "Authorization: Bearer some-other-token",
      `{"headers":{"x-api-key":"another-secret"}}`,
      "https://generativelanguage.googleapis.com/v1/models?key=AIzaUnknownKey&alt=sse",
    ].join("\n");
    const redacted = redactCredentials(text, [KEY]);
    expect(redacted).not.toContain(KEY.slice(0, 8));
    expect(redacted).not.toContain(KEY.slice(10, 30));
    expect(redacted).not.toContain("some-other-token");
    expect(redacted).not.toContain("another-secret");
    expect(redacted.split("\n")).toEqual([
      "Incorrect API key provided: <redacted>.",
      "Incorrect API key provided: <redacted>",
      "Received key <redacted> for this project",
      "Authorization: Bearer <redacted>",
      `{"headers":{"x-api-key":"<redacted>"}}`,
      "https://generativelanguage.googleapis.com/v1/models?key=AIzaUnknownKey&alt=sse",
    ]);
  });

  test("leaves the words that classify a failure, so a bad key is still a bad key", () => {
    const redacted = redactCredentials(`401 Unauthorized: invalid api key ${KEY}`, [KEY]);
    expect(redacted).toBe("401 Unauthorized: invalid api key <redacted>");
    expect(classifyModelFailure(redacted).code).toBe(ERR_AI_AUTH);
  });

  test("a short secret is matched whole; an empty one matches nothing", () => {
    expect(redactCredentials("token abc123 rejected", ["abc123", "", "  "])).toBe("token <redacted> rejected");
    expect(redactCredentials("nothing to hide here", [""])).toBe("nothing to hide here");
  });
});

/** A provider that refuses the key and quotes it back, as OpenAI does. */
function echoingProvider(): { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> } {
  return {
    fetch: async (_input, init) => {
      const authorization = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(
        JSON.stringify({
          error: {
            message: `Incorrect API key provided: ${KEY}. Request headers: Authorization: ${authorization}`,
            type: "invalid_request_error",
            code: "invalid_api_key",
          },
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      );
    },
  };
}

const ACCOUNT: LlmAccount = { kind: "api-key", provider: "openai", apiKey: KEY };

describe("the model seam", () => {
  test("a provider that echoes the key fails a one-shot request without it", async () => {
    const failure = await testLlmConnection(ACCOUNT, "gpt-4o-mini", echoingProvider()).then(
      () => null,
      (error: unknown) => error as Error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(classifyModelFailure(failure).code).toBe(ERR_AI_AUTH);
    expect(failure!.message).toContain("Incorrect API key provided");
    expect(failure!.message).not.toContain(KEY.slice(0, 8));
    expect(failure!.message).not.toContain(KEY.slice(-12));
  });

  test("a streamed request ends with the failure, without the key, in its events and its result", async () => {
    const registry = buildProviderRegistry();
    const { createModelResolver } = await import("./accounts");
    const model = createModelResolver(ACCOUNT, { smart: "gpt-4o-mini", fast: "gpt-4o-mini" }, registry)("smart");
    const stream = createStreamFn(registry, ACCOUNT, undefined, echoingProvider().fetch)(model, { messages: [] });
    const events = [];
    for await (const event of stream) events.push(event);
    const result = await stream.result();
    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toContain("Incorrect API key provided");
    expect(JSON.stringify(events)).not.toContain(KEY.slice(0, 8));
    expect(JSON.stringify(result)).not.toContain(KEY.slice(0, 8));
  });

  test("a stream that ends with a result instead of a final event forwards that result, redacted", async () => {
    const registry = {
      streamSimple: () => {
        const source = createAssistantMessageEventStream();
        queueMicrotask(() => source.end(failed(`denied ${KEY}`)));
        return source;
      },
    } as unknown as ProviderRegistry;
    const stream = createStreamFn(registry, ACCOUNT)({ id: "m" } as never, { messages: [] });
    for await (const _event of stream) {
      // Nothing but the end.
    }
    expect((await stream.result()).errorMessage).toBe("denied <redacted>");
  });

  test("a completion that fails on the wire keeps its own failure text, without the key", async () => {
    const registry = {
      completeSimple: async () => failed(`Authorization: Bearer ${KEY} rejected`),
    } as unknown as ProviderRegistry;
    const message = await createCompleteFn(registry, ACCOUNT)({ id: "m" } as never, { messages: [] });
    expect(message.errorMessage).toBe("Authorization: Bearer <redacted> rejected");
  });
});

function failed(errorMessage: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "openai",
    model: "m",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "error",
    errorMessage,
    diagnostics: [{ type: "provider-error", timestamp: 0, error: { message: errorMessage, stack: errorMessage } }],
    timestamp: Date.now(),
  };
}
