/** What a turn reports about each model round trip (the hosts show and record it). */
import { afterEach, expect, test } from "bun:test";
import { registerFauxProvider, streamSimple } from "@earendil-works/pi-ai/compat";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ThreadChunk } from "../chunks";
import { createInMemoryDeps } from "../testing/fixtures";
import { AgentThread } from "./thread";

type Metric = Extract<ThreadChunk, { type: "metric" }>;

let provider: ReturnType<typeof registerFauxProvider> | undefined;
afterEach(() => provider?.unregister());

test("each round is timed from its own start: the first words, then the whole round", async () => {
  // Slow enough that writing the answer takes longer than starting it.
  provider = registerFauxProvider({ tokensPerSecond: 400, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([
    fauxAssistantMessage([fauxToolCall("get_host_capabilities", { catalog: "tools", query: "list_books" })], {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("An answer of some length, written out one word at a time for the reader. ".repeat(2)),
  ]);
  const { deps } = createInMemoryDeps();
  const thread = new AgentThread({
    scope: { kind: "global", threadId: "metrics" },
    deps,
    resolveModel: () => provider!.getModel(),
    getApiKey: () => "fixture",
    streamFn: streamSimple,
    completeFn: async () => fauxAssistantMessage('{"new":[],"reinforced":[]}'),
  });

  const metrics: Metric[] = [];
  const began = performance.now();
  for await (const chunk of thread.sendTurn({ text: "Hello" })) if (chunk.type === "metric") metrics.push(chunk);
  const elapsed = Math.ceil(performance.now() - began);
  thread.dispose();

  expect(metrics.map((metric) => metric.round)).toEqual([1, 2]);
  for (const metric of metrics) {
    expect(metric.ttfbMs).toBeGreaterThanOrEqual(0);
    expect(metric.ttfbMs).toBeLessThanOrEqual(metric.totalMs);
  }
  // The rounds follow one another inside the turn, so their times add up to at most the turn's.
  expect(metrics[0]!.totalMs + metrics[1]!.totalMs).toBeLessThanOrEqual(elapsed + 1);
  expect(metrics[1]!.totalMs).toBeGreaterThan(metrics[1]!.ttfbMs);
  expect(metrics[1]!.tokens!.output).toBeGreaterThan(0);
});
