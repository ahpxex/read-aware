import { expect, test } from "bun:test";
import { actorCause, causalActor, eventCause } from "../../../platform/domain-actor";
import { LiveTurns } from "./live-turns";

const turn = (owner: object | null = null) => ({ parts: [], status: null, stop: () => {}, owner });

test("a turn's progress reaches the conversation's views and its end carries what it committed", () => {
  const turns = new LiveTurns();
  let heard = 0;
  const stop = turns.subscribe("thread", () => heard++);
  const send = causalActor("user");
  let live = turns.start("thread", turn(), send);
  expect(turns.get("thread")?.streaming.value).toBe(true);
  expect(eventCause(turns.get("thread")!.streaming)).toBe(actorCause(send));
  live = turns.update("thread", live, { status: "Thinking…" });
  live = turns.update("thread", live, { parts: [{ type: "text", text: "It is" }] });
  expect(turns.running("thread")).toMatchObject({ status: "Thinking…", parts: [{ type: "text", text: "It is" }] });
  const committed = Promise.resolve();
  turns.end("thread", live, causalActor("system"), committed);
  expect(turns.running("thread")).toBeNull();
  expect(turns.get("thread")).toMatchObject({ streaming: { value: false, id: "thread" }, committed });
  expect(heard).toBe(4);
  stop();
  turns.start("thread", turn(), send);
  expect(heard).toBe(4);
});

test("a superseded turn can neither report progress nor end the newer one", () => {
  const turns = new LiveTurns();
  const old = turns.start("thread", turn(), causalActor("user"));
  const newer = turns.start("thread", turn(), causalActor("user"));
  expect(turns.update("thread", old, { status: "late" })).toBe(old);
  turns.end("thread", old, causalActor("system"), Promise.resolve());
  expect(turns.running("thread")).toBe(newer);
  expect(turns.running("other")).toBeNull();
});
