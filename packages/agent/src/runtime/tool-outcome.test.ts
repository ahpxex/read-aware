/**
 * A tool call's end says how it ended, for the reader: done, failed (with the
 * stable code of what the tool threw) or interrupted (the turn was stopped
 * while the tool ran). The model still sees pi's error result either way.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import { registerFauxProvider, streamSimple } from "@earendil-works/pi-ai/compat";
import {
  fauxAssistantMessage,
  fauxToolCall,
  type FauxProviderRegistration,
} from "@earendil-works/pi-ai/providers/faux";
import { obj } from "@earendil-works/pi-schema";
import { AppError } from "@read-aware/core";
import type { ThreadChunk } from "../chunks";
import { createInMemoryDeps } from "../testing/fixtures";
import { AgentThread } from "./thread";

const TOOL = "plugin_shelf_check";

type ToolEnd = Extract<ThreadChunk, { type: "tool-step" }>;

describe("tool step outcome", () => {
  let faux: FauxProviderRegistration;

  afterEach(() => {
    faux?.unregister();
  });

  /** A thread whose model discovers and calls `TOOL` once, then answers. */
  function threadWith(execute: AgentTool["execute"]) {
    faux = registerFauxProvider({ tokensPerSecond: 100_000 });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("get_host_capabilities", { catalog: "tools", query: TOOL })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage([fauxToolCall(TOOL, {})], { stopReason: "toolUse" }),
      fauxAssistantMessage("Checked."),
    ]);
    const { deps } = createInMemoryDeps({});
    const warnings: Array<{ message: string; detail: unknown }> = [];
    deps.log = { warn: (message, detail) => warnings.push({ message, detail }), error: () => {} };
    deps.extraTools = () => [
      { name: TOOL, label: "Check", description: "Check the shelf", parameters: obj({}), execute },
    ];
    const thread = new AgentThread({
      scope: { kind: "global", threadId: "tool-outcome" },
      deps,
      resolveModel: () => faux.getModel() as Model<Api>,
      getApiKey: () => "test-key",
      completeFn: async () => fauxAssistantMessage('{"new": [], "reinforced": []}'),
      streamFn: streamSimple,
    });
    return { thread, warnings };
  }

  /** Every chunk until the turn ends, and what it threw if it failed. */
  async function run(turn: AsyncIterable<ThreadChunk>, onChunk?: (chunk: ThreadChunk) => void) {
    const chunks: ThreadChunk[] = [];
    let error: unknown;
    try {
      for await (const chunk of turn) {
        chunks.push(chunk);
        onChunk?.(chunk);
      }
    } catch (caught) {
      error = caught;
    }
    const end = chunks.find(
      (chunk): chunk is ToolEnd => chunk.type === "tool-step" && chunk.phase === "end" && chunk.tool === TOOL,
    );
    return { chunks, end, error };
  }

  const isToolStart = (chunk: ThreadChunk) =>
    chunk.type === "tool-step" && chunk.phase === "start" && chunk.tool === TOOL;

  /** A tool that runs until its call is aborted, then throws as a cancelled fetch does. */
  const untilAborted: AgentTool["execute"] = (_id, _params, signal) =>
    new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("This operation was aborted", "AbortError")), {
        once: true,
      });
    });

  test("a tool that returns its result is done", async () => {
    const { thread } = threadWith(async () => ({ content: [{ type: "text", text: "3 books" }], details: {} }));
    const { end, error } = await run(thread.sendTurn({ text: "Check my shelf" }));
    expect(error).toBeUndefined();
    expect(end).toMatchObject({ outcome: "done", isError: false, output: "3 books" });
    expect(end?.errorCode).toBeUndefined();
    thread.dispose();
  });

  test("a tool that throws a coded error failed, with that code and the raw error only in the log", async () => {
    const thrown = new AppError("library/book-not-found", "Unknown book b9; ids come from list_books");
    const { thread, warnings } = threadWith(async () => {
      throw thrown;
    });
    const { end, error } = await run(thread.sendTurn({ text: "Check my shelf" }));
    expect(error).toBeUndefined();
    expect(end).toMatchObject({ outcome: "failed", isError: true, errorCode: "library/book-not-found" });
    expect(warnings).toContainEqual({ message: `tool ${TOOL} failed`, detail: thrown });
    thread.dispose();
  });

  test("a tool that throws without a code failed, with no code", async () => {
    const { thread } = threadWith(async () => {
      throw new Error("socket hang up");
    });
    const { end } = await run(thread.sendTurn({ text: "Check my shelf" }));
    expect(end).toMatchObject({ outcome: "failed", isError: true });
    expect(end?.errorCode).toBeUndefined();
    thread.dispose();
  });

  test("a tool running when the reader stops the reply is interrupted, not failed", async () => {
    const { thread, warnings } = threadWith(untilAborted);
    const stop = new AbortController();
    const { chunks, end, error } = await run(
      thread.sendTurn({ text: "Check my shelf", signal: stop.signal }),
      (chunk) => {
        if (isToolStart(chunk)) queueMicrotask(() => stop.abort());
      },
    );
    // The turn still ends as stopped, after closing the call it cut short, once.
    expect(error).toBeDefined();
    expect(end).toMatchObject({ outcome: "interrupted", isError: true });
    expect(end?.errorCode).toBeUndefined();
    expect(end?.output).toBeUndefined();
    expect(
      chunks.filter((chunk) => chunk.type === "tool-step" && chunk.phase === "end" && chunk.tool === TOOL),
    ).toHaveLength(1);
    expect(warnings.filter((warning) => warning.message.startsWith("tool "))).toEqual([]);
    thread.dispose();
  });

  test("a tool running when its thread is disposed is interrupted", async () => {
    const { thread } = threadWith(untilAborted);
    const { end, error } = await run(thread.sendTurn({ text: "Check my shelf" }), (chunk) => {
      if (isToolStart(chunk)) queueMicrotask(() => thread.dispose());
    });
    expect(error).toBeDefined();
    expect(end).toMatchObject({ outcome: "interrupted", isError: true });
  });
});
