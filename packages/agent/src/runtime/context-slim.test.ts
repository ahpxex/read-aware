import { describe, expect, test } from "bun:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { contextTokenBudget, elideStaleToolResults, estimateTextTokens, fitContextWindow } from "./context-slim";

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

describe("fitContextWindow", () => {
  const assistant = (text: string) =>
    ({ role: "assistant", content: [{ type: "text", text }], timestamp: 0 }) as unknown as AgentMessage;
  const cost = (messages: AgentMessage[]) => estimateTextTokens(JSON.stringify(messages));

  test("a request within the window is sent as it is", () => {
    const messages = [user("q"), toolResult("章".repeat(20_000)), assistant("a")];
    expect(fitContextWindow(messages, 100_000)).toBe(messages);
  });

  test("the turn's own tool results are trimmed oldest first, only as far as needed", () => {
    const chapter = (mark: string) => toolResult(mark + "章".repeat(10_000));
    const messages = [user("q"), chapter("一"), assistant("a"), chapter("二"), assistant("b"), chapter("三")];
    const fitted = fitContextWindow(messages, 25_000);
    expect(cost(fitted)).toBeLessThanOrEqual(25_000);
    expect(resultText(fitted[1]!).length).toBeLessThan(1_000);
    expect(resultText(fitted[1]!)).toContain("read_chapter");
    expect(fitted[3]).toBe(messages[3]!);
    expect(fitted[5]).toBe(messages[5]!);
  });

  test("a result the model has not read yet keeps as much as fits", () => {
    const messages = [user("q"), assistant("a"), toolResult("章".repeat(50_000))];
    const fitted = fitContextWindow(messages, 20_000);
    expect(cost(fitted)).toBeLessThanOrEqual(20_000);
    expect(resultText(fitted[2]!).length).toBeGreaterThan(15_000);
    expect(resultText(fitted[2]!)).toContain("ask for less");
  });

  test("earlier turns go once trimming is not enough; the current message never does", () => {
    const long = "字".repeat(10_000);
    const messages = [user(long), assistant(long), user(long), assistant(long), user("now")];
    const fitted = fitContextWindow(messages, 25_000);
    expect(fitted).toEqual([messages[2]!, messages[3]!, messages[4]!]);
    expect(fitContextWindow([user(long)], 10)).toEqual([user(long)]);
  });

  test("an image counts as an image, not as its bytes", () => {
    const image = {
      ...toolResult(""),
      content: [{ type: "image", mimeType: "image/png", data: "A".repeat(4_000_000) }],
    } as AgentMessage;
    const messages = [user("q"), image];
    expect(fitContextWindow(messages, 5_000)).toBe(messages);
  });

  test("the budget leaves room for the reply", () => {
    expect(contextTokenBudget({ contextWindow: 128_000, maxTokens: 8_000 })).toBe(108_000);
    // A model that may answer with its whole window still gets a prompt.
    expect(contextTokenBudget({ contextWindow: 128_000, maxTokens: 128_000 })).toBe(86_400);
  });
});
