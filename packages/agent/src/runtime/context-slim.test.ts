import { describe, expect, test } from "bun:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { elideStaleToolResults } from "./context-slim";

const user = (text: string) => ({ role: "user", content: text, timestamp: 0 }) as unknown as AgentMessage;
const toolResult = (text: string, toolName = "read_chapter") =>
  ({
    role: "toolResult",
    toolCallId: "t1",
    toolName,
    content: [{ type: "text", text }],
    isError: false,
    timestamp: 0,
  }) as unknown as AgentMessage;

function resultText(message: AgentMessage): string {
  return (message as { content: Array<{ text: string }> }).content[0].text;
}

describe("elideStaleToolResults", () => {
  test("折叠最后一个用户消息之前的大工具结果，保留头部与说明", () => {
    const big = "正".repeat(5000);
    const messages = [user("q1"), toolResult(big), user("q2"), toolResult(big)];
    const slimmed = elideStaleToolResults(messages, 100);

    expect(resultText(slimmed[1]).length).toBeLessThan(300);
    expect(resultText(slimmed[1])).toContain("正".repeat(100));
    expect(resultText(slimmed[1])).toContain("read_chapter");
    // 当前轮（最后一个用户消息之后）的结果原样保留
    expect(resultText(slimmed[3])).toBe(big);
  });

  test("小结果与非 toolResult 消息不动，且不改原数组", () => {
    const messages = [user("q1"), toolResult("short"), user("q2")];
    const slimmed = elideStaleToolResults(messages, 100);
    expect(slimmed[1]).toBe(messages[1]);
    expect(slimmed[0]).toBe(messages[0]);
  });

  test("单轮对话（没有历史轮）原样返回", () => {
    const big = "字".repeat(5000);
    const messages = [user("q1"), toolResult(big)];
    expect(elideStaleToolResults(messages, 100)).toBe(messages);
  });
});

test("earlier image blocks are removed even when their text metadata is short", () => {
  const image = {
    ...toolResult("image metadata"),
    content: [
      { type: "image", mimeType: "image/png", data: "AAAA" },
      { type: "text", text: "image metadata" },
    ],
  } as AgentMessage;
  const messages = [user("q1"), image, user("q2"), image];
  const result = elideStaleToolResults(messages);
  expect(JSON.stringify(result[1])).not.toContain("AAAA");
  expect(resultText(result[1])).toContain("image inputs");
  expect(result[3]).toBe(image);
});

test("completed turns release pixel payloads from retained state while preserving tool identity and metadata", async () => {
  const { releaseToolImages } = await import("./context-slim");
  const message = {
    ...toolResult("descriptor", "read_book_image"),
    content: [
      { type: "text", text: "descriptor" },
      { type: "image", mimeType: "image/png", data: "AAAA" },
    ],
  } as AgentMessage;
  const [released] = releaseToolImages([message]);
  expect(released).toMatchObject({
    toolCallId: "t1",
    toolName: "read_book_image",
    content: [{ type: "text", text: "descriptor" }, { type: "text" }],
  });
  expect(JSON.stringify(released)).not.toContain("AAAA");
  expect(JSON.stringify(message)).toContain("AAAA");
});

test("a result is trimmed only past the limit, and says how much went", () => {
  const trim = (text: string) => resultText(elideStaleToolResults([user("q1"), toolResult(text), user("q2")], 100)[1]!);
  expect(trim("a".repeat(100))).toBe("a".repeat(100));
  const stub = trim("a".repeat(101));
  expect(stub.startsWith(`${"a".repeat(100)}\n…[1 chars of this earlier read_chapter result`)).toBe(true);
});

test("by default an earlier result keeps its first 600 characters", () => {
  const trim = (length: number) =>
    resultText(elideStaleToolResults([user("q1"), toolResult("a".repeat(length)), user("q2")])[1]!);
  expect(trim(600)).toBe("a".repeat(600));
  expect(trim(601).startsWith(`${"a".repeat(600)}\n…[1 chars`)).toBe(true);
});

test("a result split over several blocks is measured whole and joined by line", () => {
  const blocks = (...texts: string[]) =>
    ({ ...toolResult(""), content: texts.map((text) => ({ type: "text", text })) }) as unknown as AgentMessage;
  const [, whole, , split] = elideStaleToolResults(
    [
      user("q1"),
      blocks("a".repeat(50), "b".repeat(50)),
      user("q2"),
      blocks("a".repeat(50), "b".repeat(51)),
      user("q3"),
    ],
    100,
  );
  expect((whole as unknown as { content: unknown[] }).content).toHaveLength(2);
  expect(resultText(split!).startsWith(`${"a".repeat(50)}\n${"b".repeat(49)}\n…[1 chars`)).toBe(true);
});
