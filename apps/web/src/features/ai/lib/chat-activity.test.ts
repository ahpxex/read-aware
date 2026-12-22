import { expect, test } from "bun:test";
import { groupChatActivity } from "./chat-activity";
import { appendStreamChunk } from "./chat-stream";
import type { ChatAssistantPart, ChatToolPart } from "./chat-types";

const search: ChatToolPart = { type: "tool", id: "search", tool: "web_search", state: "done" };
const fetch: ChatToolPart = { type: "tool", id: "fetch", tool: "web_fetch", state: "running" };

test("one activity group across prose and images preserves visible content order and the source timeline", () => {
  const intro: ChatAssistantPart = { type: "text", text: "Let me look that up." };
  const reasoning: ChatAssistantPart = { type: "thinking", text: "Find the original source." };
  const image: ChatAssistantPart = { type: "reference", id: "images", reference: { kind: "web-images", images: [] } };
  const reply: ChatAssistantPart = { type: "text", text: "Here is the result." };
  const parts = [intro, search, image, reasoning, fetch, reply];
  const before = structuredClone(parts);

  expect(groupChatActivity(parts)).toEqual([
    intro,
    { type: "activity", tools: [search, fetch], thought: "Find the original source.", precedesProse: true },
    image,
    reply,
  ]);
  expect(parts).toEqual(before);
});

test("the group keeps its place from the first thought while later rounds stream", () => {
  let parts: ChatAssistantPart[] = [];
  const positions: number[] = [];
  const position = () => groupChatActivity(parts).findIndex((part) => part.type === "activity");
  parts = appendStreamChunk(parts, { type: "thinking", text: "Find the scene." });
  positions.push(position());
  parts = appendStreamChunk(parts, { type: "tool", phase: "start", id: "a", tool: "search_book_text" });
  parts = appendStreamChunk(parts, { type: "tool", phase: "end", id: "a", outcome: "done" });
  positions.push(position());
  parts = appendStreamChunk(parts, { type: "thinking", text: "Now read chapter 27." });
  positions.push(position());
  parts = appendStreamChunk(parts, { type: "tool", phase: "start", id: "b", tool: "read_chapter" });
  positions.push(position());

  expect(positions).toEqual([0, 0, 0, 0]);
  const [activity] = groupChatActivity(parts);
  expect(activity).toMatchObject({
    tools: [{ id: "a" }, { id: "b" }],
    thought: "Find the scene.\n\nNow read chapter 27.",
  });
});

test("settled turns drop reasoning paragraphs a later round repeated", () => {
  const parts: ChatAssistantPart[] = [
    { type: "thinking", text: "Check the passage." },
    search,
    { type: "thinking", text: "Check the passage.\n\nThen answer." },
  ];
  expect(groupChatActivity(parts, { dedupeThought: true })[0]).toMatchObject({
    thought: "Check the passage.\n\nThen answer.",
  });
  expect(groupChatActivity(parts)[0]).toMatchObject({
    thought: "Check the passage.\n\nCheck the passage.\n\nThen answer.",
  });
});

test("a pending interaction stays visible while its calling tool is grouped", () => {
  const prompt: ChatAssistantPart = {
    type: "interaction",
    id: "confirm",
    state: "pending",
    request: { id: "confirm", threadKey: "global:test", kind: "permission", action: "delete-book", subject: "Example" },
  };
  const running: ChatToolPart = { type: "tool", id: "delete", tool: "delete_book", state: "running" };
  expect(groupChatActivity([search, running, prompt])).toEqual([
    { type: "activity", tools: [search, running], thought: "", precedesProse: false },
    prompt,
  ]);
});

test("reasoning without tools is an activity group too, so the first call grows it instead of replacing it", () => {
  const parts: ChatAssistantPart[] = [
    { type: "thinking", text: "Check the passage." },
    { type: "text", text: "The answer." },
  ];
  expect(groupChatActivity(parts)).toEqual([
    { type: "activity", tools: [], thought: "Check the passage.", precedesProse: true },
    { type: "text", text: "The answer." },
  ]);
});

test("turns without work keep their prose, and blank reasoning shows nothing", () => {
  const prose: ChatAssistantPart = { type: "text", text: "The answer." };
  const blankThought: ChatAssistantPart = { type: "thinking", text: "  " };
  expect(groupChatActivity([prose])).toEqual([prose]);
  expect(groupChatActivity([blankThought])).toEqual([]);
  // One character of reasoning is something to show; the blank run before it is not.
  expect(groupChatActivity([blankThought, prose, { type: "thinking", text: " 想" }])).toMatchObject([
    prose,
    { type: "activity", tools: [], precedesProse: false },
  ]);
  expect(groupChatActivity([])).toEqual([]);
});

test("only prose after the group marks it as preceding the answer", () => {
  const intro: ChatAssistantPart = { type: "text", text: "Let me look that up." };
  const blank: ChatAssistantPart = { type: "text", text: "  " };
  expect(groupChatActivity([intro, search, blank, fetch])).toEqual([
    intro,
    { type: "activity", tools: [search, fetch], thought: "", precedesProse: false },
    blank,
  ]);
});
