/**
 * The reader's marks on a conversation's replies as the panel follows them:
 * read from the store, read again when a conversation changes, let go with
 * the panel. Only the native store answers (`ai_chat_marks`, `commit_events`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { emitAppEvent } from "@/platform/app-events";
import type { AnswerMark } from "../lib/conversation-store";
import { useAnswerMarks } from "./useAnswerMarks";

let app: AppDom;
let marks: ReturnType<typeof useAnswerMarks>;
beforeEach(async () => {
  app = await installAppDom();
  app.native
    .answer("ai_chat_marks", ({ conversationId }: { conversationId: string }) => stored.get(conversationId) ?? [])
    .answer("commit_events", { appended: 1, applied: 1 })
    .answer("set_kv", null);
  stored.clear();
});
afterEach(() => app.cleanup());

const stored = new Map<string, AnswerMark[]>();
const mark = (conversationId: string, messageId: string, quote: string, start = 0): AnswerMark => ({
  id: `mark-${quote}`,
  conversationId,
  messageId,
  quote,
  prefix: "",
  suffix: "",
  start,
  color: "yellow",
  style: "highlight",
  createdAt: "2026-12-01T10:00:00.000Z",
});
function Marks({ conversation }: { conversation: string }) {
  marks = useAnswerMarks(conversation);
  return null;
}
const shown = () => [...marks.byMessage].map(([id, items]) => [id, items.map((item) => item.quote)]);
const reads = () => (app.native.callsTo("ai_chat_marks") as { conversationId: string }[]).map((c) => c.conversationId);
const changed = () => act(async () => emitAppEvent("conversations-changed", {}, "system"));
const committed = () =>
  (app.native.callsTo("commit_events") as { events: { type: string; payload: object }[] }[]).flatMap(
    ({ events }) => events,
  );

test("marks are grouped by reply and follow every change to the conversation", async () => {
  stored.set("walden", [mark("walden", "m1", "pond"), mark("walden", "m2", "ice"), mark("walden", "m1", "woods")]);
  await app.render(<Marks conversation="walden" />);
  await eventually(() =>
    expect(shown()).toEqual([
      ["m1", ["pond", "woods"]],
      ["m2", ["ice"]],
    ]),
  );
  stored.set("walden", [mark("walden", "m2", "ice")]);
  await changed();
  await eventually(() => expect(shown()).toEqual([["m2", ["ice"]]]));
});

test("another book's chat shows its own marks, and the one left is no longer read", async () => {
  stored.set("walden", [mark("walden", "m1", "pond")]);
  const emma = Promise.withResolvers<AnswerMark[]>();
  app.native.answer("ai_chat_marks", ({ conversationId }: { conversationId: string }) =>
    conversationId === "emma" ? emma.promise : (stored.get(conversationId) ?? []),
  );
  await app.render(<Marks conversation="walden" />);
  await eventually(() => expect(shown()).toEqual([["m1", ["pond"]]]));
  await app.render(<Marks conversation="emma" />);
  // Not read yet: none, and not the other book's.
  expect(shown()).toEqual([]);
  await act(async () => emma.resolve([mark("emma", "m9", "Hartfield")]));
  await eventually(() => expect(shown()).toEqual([["m9", ["Hartfield"]]]));

  const before = reads().length;
  await changed();
  await eventually(() => expect(reads().length).toBeGreaterThan(before));
  expect(reads().slice(before)).toEqual(["emma"]);
  await app.render(<></>);
  const after = reads().length;
  await changed();
  expect(reads()).toHaveLength(after);
});

test("marks that can't be read again stay on screen beside the reason, until a retry reads them", async () => {
  stored.set("walden", [mark("walden", "m1", "pond")]);
  await app.render(<Marks conversation="walden" />);
  await eventually(() => expect(shown()).toHaveLength(1));
  app.native.fail("ai_chat_marks", "db/locked", "database is locked");
  await changed();
  await eventually(() => expect(marks.loadFailure?.retryable).toBe(true));
  expect(shown()).toEqual([["m1", ["pond"]]]);
  app.native.answer("ai_chat_marks", [mark("walden", "m1", "ice")]);
  await act(async () => marks.retryLoad());
  await eventually(() => expect(shown()).toEqual([["m1", ["ice"]]]));
  expect(marks.loadFailure).toBeNull();
});

test("words marked again change style in place; the same style twice changes nothing", async () => {
  stored.set("walden", [mark("walden", "m1", "the pond", 4)]);
  await app.render(<Marks conversation="walden" />);
  await eventually(() => expect(shown()).toHaveLength(1));
  const select = (quote: string, start: number) => ({
    messageId: "m1",
    anchor: { quote, prefix: "", suffix: "", start },
  });
  const make = (quote: string, start: number, style: "highlight" | "underline") =>
    act(async () => marks.mark(select(quote, start), style));
  await make("the pond", 4, "highlight");
  expect(committed()).toEqual([]);
  await make("the pond", 4, "underline");
  await eventually(() => expect(committed()).toHaveLength(1));
  expect(committed()[0]).toMatchObject({ type: "aiMessage.markChanged", payload: { style: "underline" } });
  // The same words elsewhere in the reply are another mark.
  await make("the pond", 30, "highlight");
  await eventually(() => expect(committed()).toHaveLength(2));
  expect(committed()[1]).toMatchObject({ type: "aiMessage.marked", payload: { quote: "the pond", start: 30 } });
});

test("a mark taken off a reply comes back with Undo; one that can't come back says so", async () => {
  const pond = mark("walden", "m1", "the pond", 4);
  stored.set("walden", [pond]);
  await app.render(<Marks conversation="walden" />);
  await eventually(() => expect(shown()).toHaveLength(1));
  await act(async () => marks.unmark(pond));
  const { id, createdAt: _made, ...fields } = pond;
  await app.user.click(await app.screen.findByRole("button", { name: "Undo" }));
  await eventually(() => expect(committed()).toHaveLength(2));
  expect(committed()[1]).toMatchObject({
    type: "aiMessage.marked",
    createdAt: pond.createdAt,
    payload: { markId: id, ...fields },
  });

  await act(async () => marks.unmark(pond));
  const undo = await app.screen.findByRole("button", { name: "Undo" });
  app.native.fail("commit_events", "db/locked", "database is locked");
  await app.user.click(undo);
  await app.screen.findByText("Couldn’t bring it back");
  expect(app.screen.getByRole("status").textContent).toContain("ReadAware is busy with your library.");
});
