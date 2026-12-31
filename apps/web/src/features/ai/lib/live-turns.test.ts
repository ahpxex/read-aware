import { expect, test } from "bun:test";
import { actorCause, causalActor, eventCause } from "@/platform/domain-actor";
import type { ChatMessage } from "./chat-types";
import { LiveTurns } from "./live-turns";

const turn = (question = "q1") => ({
  parts: [],
  status: null,
  stop: () => {},
  question,
  reply: `reply-to-${question}`,
});
const message = (id: string): ChatMessage => ({
  id,
  role: id.startsWith("q") ? "user" : "assistant",
  content: id,
  createdAt: "2026-12-29T09:00:00.000Z",
});
const [q1, a1, q2, a2] = ["q1", "a1", "q2", "a2"].map(message) as [ChatMessage, ChatMessage, ChatMessage, ChatMessage];
const ids = (messages: readonly ChatMessage[] | null | undefined) => messages?.map((item) => item.id) ?? null;

test("a turn's progress reaches the conversation's views, and what it said is held until it is saved", () => {
  const turns = new LiveTurns();
  let heard = 0;
  const stop = turns.subscribe("thread", () => heard++);
  const send = causalActor("user");
  let live = turns.start("thread", turn(), send, [q1]);
  expect(turns.get("thread")?.streaming.value).toBe(true);
  expect(eventCause(turns.get("thread")!.streaming)).toBe(actorCause(send));
  expect(ids(turns.held("thread"))).toEqual(["q1"]);
  live = turns.update("thread", live, { status: "Thinking…" });
  live = turns.update("thread", live, { parts: [{ type: "text", text: "It is" }] });
  expect(turns.running("thread")).toMatchObject({ status: "Thinking…", parts: [{ type: "text", text: "It is" }] });
  turns.end("thread", live, causalActor("system"), [q1, a1]);
  expect(turns.running("thread")).toBeNull();
  expect(turns.get("thread")?.streaming).toMatchObject({ value: false, id: "thread" });
  expect(ids(turns.held("thread"))).toEqual(["q1", "a1"]);
  turns.saved("thread", null);
  expect(turns.held("thread")).toBeNull();
  expect(heard).toBe(5);
  stop();
  turns.start("thread", turn(), send, [q1]);
  expect(heard).toBe(5);
});

test("a superseded turn can neither report progress nor end the newer one", () => {
  const turns = new LiveTurns();
  const old = turns.start("thread", turn(), causalActor("user"), [q1]);
  const newer = turns.start("thread", turn("q2"), causalActor("user"), [q1, q2]);
  expect(turns.update("thread", old, { status: "late" })).toBe(old);
  turns.end("thread", old, causalActor("system"), [q1, a1]);
  // Nor does the settling of an earlier save let go of what the newer one says.
  turns.saved("thread", null);
  expect(turns.running("thread")).toBe(newer);
  expect(ids(turns.held("thread"))).toEqual(["q1", "q2"]);
  expect(turns.running("other")).toBeNull();
});

test("a turn the store did not take is held until the next turn carries it, or the conversation is cleared", () => {
  const turns = new LiveTurns();
  const refuse = () => {
    turns.end("thread", turns.start("thread", turn(), "user", [q1]), "user", [q1, a1]);
    turns.saved("thread", { messages: [q1, a1], error: new Error("locked") });
  };
  refuse();
  expect(ids(turns.get("thread")?.unsaved?.messages)).toEqual(["q1", "a1"]);
  turns.start("thread", turn("q2"), "user", [q1, a1, q2]);
  expect(turns.get("thread")?.unsaved).toBeNull();
  expect(ids(turns.held("thread"))).toEqual(["q1", "a1", "q2"]);
  refuse();
  turns.discardUnsaved("thread");
  expect(turns.held("thread")).toBeNull();
});

test("messages deleted beside the chat leave what a turn says and what is unsaved, which ends once all of it is stored", () => {
  const turns = new LiveTurns();
  const live = turns.start("thread", turn("q2"), "user", [q1, a1, q2]);
  turns.removeMessages("thread", new Set(["q1", "a1"]), "user", () => true);
  expect(ids(turns.held("thread"))).toEqual(["q2"]);
  expect(turns.running("thread")).toBe(live);
  turns.end("thread", live, "user", [q2, a2]);
  turns.saved("thread", { messages: [q1, q2, a2], error: new Error("locked") });
  turns.removeMessages("thread", new Set(["q1"]), "user", () => false);
  expect(ids(turns.get("thread")?.unsaved?.messages)).toEqual(["q2", "a2"]);
  turns.removeMessages("thread", new Set(["a2"]), "user", (left) => left.every((item) => item.id === "q2"));
  expect(turns.held("thread")).toBeNull();
  // An answer whose question is deleted is not written any further.
  const stops: unknown[] = [];
  turns.start("thread", { ...turn("q2"), stop: (source) => stops.push(source) }, "user", [q1, a1, q2]);
  turns.removeMessages("thread", new Set(["q1"]), "user", () => true);
  expect(stops).toEqual([]);
  turns.removeMessages("thread", new Set(["q2"]), "user", () => true);
  expect(stops).toEqual(["user"]);
  // Nothing is made up for a conversation without a turn.
  turns.removeMessages("other", new Set(["q1"]), "user", () => true);
  expect(turns.get("other")).toBeUndefined();
});

test("an undone delete is back in what a turn says, in what is unsaved and in every view", () => {
  const turns = new LiveTurns();
  const putBack = (messages: readonly ChatMessage[]) => [q1, a1, ...messages];
  const views: string[][] = [];
  const leave = turns.onRestored("thread", (back) => views.push(ids(back([q2]))!));
  const live = turns.start("thread", turn("q2"), "user", [q2]);
  turns.restoreMessages("thread", putBack);
  expect(ids(turns.held("thread"))).toEqual(["q1", "a1", "q2"]);
  expect(turns.running("thread")).toBe(live);
  expect(views).toEqual([["q1", "a1", "q2"]]);
  leave();
  turns.end("thread", live, "user", [q2, a2]);
  turns.saved("thread", { messages: [q2, a2], error: new Error("locked") });
  turns.restoreMessages("thread", putBack);
  expect(ids(turns.get("thread")?.unsaved?.messages)).toEqual(["q1", "a1", "q2", "a2"]);
  expect(ids(turns.last("thread"))).toEqual(["q1", "a1", "q2", "a2"]);
  expect(views).toHaveLength(1);
  // Nothing is made up for a conversation without a turn.
  turns.restoreMessages("other", putBack);
  expect(turns.get("other")).toBeUndefined();
});
