import { expect, test } from "bun:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { obj } from "@earendil-works/pi-schema";
import { limitToolResults } from "./tool-result-limit";

const run = async (content: unknown[], max: number) => {
  const tool = {
    name: "listing",
    label: "Listing",
    description: "",
    parameters: obj({}),
    execute: async () => ({ content, details: { kept: true } }),
  } as unknown as AgentTool;
  return limitToolResults([tool], max)[0]!.execute("call", {});
};
const text = (value: string) => ({ type: "text", text: value });

test("a result within the limit passes through untouched", async () => {
  expect(await run([text("12345")], 5)).toEqual({ content: [text("12345")], details: { kept: true } } as never);
});

test("a longer one is cut across its blocks, says so, and keeps its images and details", async () => {
  const image = { type: "image", mimeType: "image/png", data: "AAAA" };
  const result = await run([text("1234"), image, text("56789"), text("gone")], 6);
  expect(result.content.slice(0, 3)).toEqual([text("1234"), image, text("56")] as never);
  expect((result.content[3] as { text: string }).text).toContain("first 6 of 13 characters");
  expect(result.content).toHaveLength(4);
  expect(result.details).toEqual({ kept: true });
});

test("the cut never leaves half a character", async () => {
  const result = await run([text("ab😀cd")], 3);
  expect(result.content[0]).toEqual(text("ab") as never);
});
