/** A tool step as the reader sees it: its words without its pictures, how it ended, and what it threw. */
import { expect, test } from "bun:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { recordToolFailures, toolResultText, toolStepOutcome } from "./tool-trace";

test("a result is its text, blocks on their own lines, without images or blank blocks", () => {
  const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
  const text = (value: string) => ({ type: "text" as const, text: value });
  expect(toolResultText({ content: [text("one"), image, text(" \n"), text("two")], details: { secret: 1 } })).toBe(
    "one\ntwo",
  );
  expect(toolResultText({ content: [image, text("  ")], details: null })).toBeUndefined();
  expect(toolResultText({ content: [], details: null })).toBeUndefined();
});

test("a step that ended in error is a failure, unless the turn was being stopped", () => {
  expect(toolStepOutcome(false, false)).toBe("done");
  expect(toolStepOutcome(false, true)).toBe("done");
  expect(toolStepOutcome(true, false)).toBe("failed");
  expect(toolStepOutcome(true, true)).toBe("interrupted");
});

test("what a call threw is kept under that call, and still thrown to the model", async () => {
  const failure = new Error("no such chapter");
  const result = { content: [], details: null };
  const execute = async (id: string) => {
    if (id === "bad") throw failure;
    return result;
  };
  const thrown = new Map<string, unknown>();
  const [tool] = recordToolFailures([{ name: "read_chapter", execute } as unknown as AgentTool], thrown);
  expect(tool!.name).toBe("read_chapter");
  expect(await tool!.execute("good", {})).toBe(result);
  expect(thrown.size).toBe(0);
  await expect(tool!.execute("bad", {})).rejects.toBe(failure);
  expect([...thrown]).toEqual([["bad", failure]]);
});
