/**
 * Semantic tests for `patchedDependencies` reachable from this package:
 * `openai` and `@anthropic-ai/sdk` (both via `@earendil-works/pi-ai`) carried a
 * lookbehind in their path-parameter guard, and pi-ai used one to drop lone
 * surrogates and as token boundaries in its retry and context-overflow error
 * classifiers — code the app ships to iOS 16.0 WebKit, which cannot parse
 * lookbehind (issue #41). These exercise the real patched modules, so a lost
 * or reverted patch fails here.
 */
import { describe, expect, test } from "bun:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const piAi = Bun.resolveSync("@earendil-works/pi-ai", new URL("./probe.ts", import.meta.url).pathname);
// piAi: <store>/node_modules/@earendil-works/pi-ai/dist/index.js — its sibling
// packages in the store are its own dependencies (openai, @anthropic-ai/sdk).
const sibling = (name: string, file: string) =>
  pathToFileURL(join(dirname(dirname(dirname(dirname(piAi)))), name, file)).href;

type PathTag = (statics: TemplateStringsArray, ...params: unknown[]) => string;

const loadPath = async (name: string): Promise<PathTag> => {
  const module = (await import(sibling(name, "internal/utils/path.mjs"))) as { path: PathTag };
  return module.path;
};

describe.each(["openai", "@anthropic-ai/sdk"])("%s path tag", (name) => {
  test("rejects dot-segments with the same spans and accepts safe paths", async () => {
    const path = await loadPath(name);
    expect(path`/v1/${"model"}/run${""}`).toBe("/v1/model/run");

    const message = (fn: () => string) => {
      try {
        fn();
      } catch (error) {
        return String(error);
      }
      throw new Error("expected a throw");
    };
    for (const bad of ["..", "."]) {
      const error = message(() => path`/v1/${bad}/run`);
      expect(error).toContain("invalid segments");
    }
    // `%` in a parameter is percent-encoded before the check; the encoded-dot
    // guard only fires for segments in the literal parts of the template.
    expect(message(() => path(["/v1/%2e%2E/", "/run"] as never, "ok" as never))).toContain("invalid segments");
    // The underline still lands on the segment, not the boundary slash.
    const error = message(() => path`/v1/${".."}/run`);
    const lines = error.split("\n");
    const pathLine = lines.findIndex((line) => line === "/v1/../run");
    expect(pathLine).toBeGreaterThan(-1);
    expect(lines[pathLine + 1]).toBe("    ^^");
  });
});

/** A failed assistant turn as the classifiers receive it. */
const failure = (errorMessage: string): AssistantMessage => ({
  role: "assistant",
  content: [],
  api: "openai-completions",
  provider: "test",
  model: "test",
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
  timestamp: 0,
});

describe("@earendil-works/pi-ai error classifiers", () => {
  test("status codes and socket errors retry only as standalone tokens", async () => {
    const { isRetryableAssistantError } = await import("@earendil-works/pi-ai/utils/retry");
    for (const retryable of ["503", "HTTP 503 Service Unavailable", "(525)", "read ECONNRESET", "ETIMEDOUT"])
      expect(isRetryableAssistantError(failure(retryable))).toBe(true);
    for (const terminal of ["request id 15030", "a5030b", "xECONNRESET", "ECONNRESET_1", "bad request"])
      expect(isRetryableAssistantError(failure(terminal))).toBe(false);
  });

  test("request_too_large is an overflow only as its own identifier", async () => {
    const { isContextOverflow } = await import("@earendil-works/pi-ai/utils/overflow");
    expect(isContextOverflow(failure("request_too_large"))).toBe(true);
    expect(isContextOverflow(failure('413 {"error":{"type":"request_too_large"}}'))).toBe(true);
    expect(isContextOverflow(failure("plugin_request_too_large"))).toBe(false);
    expect(isContextOverflow(failure("request_too_large_x"))).toBe(false);
  });
});

describe("@earendil-works/pi-ai sanitizeSurrogates", () => {
  test("drops only lone surrogates", async () => {
    const { sanitizeSurrogates } = (await import("@earendil-works/pi-ai/utils/sanitize-unicode")) as {
      sanitizeSurrogates: (text: string) => string;
    };
    expect(sanitizeSurrogates("Hello 🙈 World")).toBe("Hello 🙈 World");
    expect(sanitizeSurrogates(`Text ${String.fromCharCode(0xd83d)} here`)).toBe("Text  here");
    expect(sanitizeSurrogates(`Text ${String.fromCharCode(0xdc00)} here`)).toBe("Text  here");
    expect(sanitizeSurrogates(`a${String.fromCharCode(0xd83d, 0xde00)}b`)).toBe("a😀b");
  });
});
