import { afterEach, expect, test } from "bun:test";
import * as events from "@/platform/domain-events";
import { installNativeShell } from "@tests/helpers/native-shell";
import {
  ANSWER_MARK_CONTEXT_CHARS,
  type AnswerMark,
  changeAnswerMark,
  deleteConversation,
  isStored,
  loadConversation,
  markAnswer,
  removeConversationMessages,
  restoreConversation,
  saveConversation,
  unmarkAnswer,
} from "./conversation-store";
import type { ChatMessage } from "./chat-types";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function host(
  commit: (args: any) => Promise<unknown> = async (args) => ({
    appended: args.events.length,
    applied: args.events.length,
  }),
) {
  const native = installNativeShell()
    .answer("local_device_get", { deviceId: "save-proof", lastHlcWallMs: null, lastHlcCounter: null })
    .answer("ai_chat_load", [])
    .answer("ai_chat_marks", [])
    .answer("ai_chat_commit", commit)
    .answer("ai_chat_restore", commit);
  const observed: string[] = [];
  const off = events.onDomainEventBroadcast((event) => {
    observed.push(event.type === "aiMessage.appended" ? `${event.type}:${event.payload.messageId}` : event.type);
  });
  cleanups.push(() => {
    off();
    native.restore();
  });
  return {
    native,
    get calls() {
      return native.calls;
    },
    observed,
    commits: () => native.callsTo("ai_chat_commit").map((args) => ({ args: args as any })),
  };
}

const user: ChatMessage = {
  id: "u1",
  role: "user",
  content: "Why?",
  createdAt: "2026-09-27T00:00:00Z",
  attachments: [{ kind: "selection", text: "passage", cfiRange: "epubcfi(/6/2)", chapterHref: "ch1" }],
};
const answer: ChatMessage = {
  id: "a1",
  role: "assistant",
  content: "Because.",
  createdAt: "2026-09-27T00:00:01Z",
  parts: [{ type: "text", text: "Because." }],
};
const failed: ChatMessage = {
  id: "e1",
  role: "assistant",
  content: "",
  createdAt: "2026-09-27T00:00:02Z",
  error: "network reset",
};

test("a save is one native call: facts ride only in events, presentation carries only local columns", async () => {
  const h = host();
  await saveConversation("thread-save-one", [user, answer, failed]);
  // `local_device_get` is memoized per process, so only the writes are asserted: exactly one, the atomic commit.
  expect(h.calls.map((call) => call.command).filter((command) => command !== "local_device_get")).toEqual([
    "ai_chat_load",
    "ai_chat_commit",
  ]);
  const [{ args }] = h.commits();
  expect(args.conversationId).toBe("thread-save-one");
  expect(args.events.map((event: any) => [event.type, event.payload.messageId ?? null])).toEqual([
    ["aiConversation.started", null],
    ["aiMessage.appended", "u1"],
    ["aiMessage.appended", "a1"],
  ]);
  expect(args.events[1].payload).toMatchObject({ role: "user", seq: 0, content: "Why?" });
  // Event-backed rows: display order and rendered parts only — no role, content, time or attachments.
  expect(args.presentation).toEqual([
    { id: "u1", seq: 0 },
    { id: "a1", seq: 1, partsJson: JSON.stringify(answer.parts) },
  ]);
  // The failed turn has no event; it travels whole as a device-local stub.
  expect(args.errorStubs).toEqual([
    {
      id: "e1",
      conversationId: "thread-save-one",
      role: "assistant",
      seq: 2,
      content: "",
      createdAt: failed.createdAt,
      error: "network reset",
    },
  ]);
  expect(h.observed).toEqual(["aiConversation.started", "aiMessage.appended:u1", "aiMessage.appended:a1"]);
});

test("a question saves the words of a reply it quotes with the reply they are from", async () => {
  const h = host();
  const asked: ChatMessage = {
    ...user,
    id: "u2",
    attachments: [...user.attachments!, { kind: "quote", text: "Because", messageId: "a1" }],
  };
  await saveConversation("thread-save-quote", [asked]);
  expect(h.commits()[0]!.args.events[1].payload.attachments).toMatchObject([
    { kind: "selection", text: "passage", anchor: "epubcfi(/6/2)" },
    { kind: "quote", text: "Because", messageId: "a1" },
  ]);
});

test("a rejected save broadcasts nothing and keeps its facts pending for the next save", async () => {
  const h = host();
  h.native.fail("ai_chat_commit", "db/locked", "synthetic commit failure");
  await expect(saveConversation("thread-save-two", [user])).rejects.toMatchObject({ code: "db/locked" });
  expect(h.observed).toEqual([]);
  h.native.answer("ai_chat_commit", (args: any) => ({ appended: args.events.length, applied: args.events.length }));
  await saveConversation("thread-save-two", [user, answer]);
  // The baseline did not advance past the failed write: the user's turn is re-sent with the reply.
  expect(h.commits()[1]!.args.events.map((event: any) => event.payload.messageId ?? event.type)).toEqual([
    "aiConversation.started",
    "u1",
    "a1",
  ]);
  expect(h.observed).toEqual(["aiConversation.started", "aiMessage.appended:u1", "aiMessage.appended:a1"]);
});

test("a presentation-only save still commits through the same native transaction without events", async () => {
  const h = host();
  await saveConversation("thread-save-three", [user, answer, failed]);
  h.observed.length = 0;
  const rerendered: ChatMessage = { ...answer, parts: [{ type: "text", text: "Because, rendered." }] };
  await saveConversation("thread-save-three", [user, rerendered]);
  const last = h.commits().at(-1)!.args;
  expect(last.events).toEqual([]);
  expect(last.presentation).toEqual([
    { id: "u1", seq: 0 },
    { id: "a1", seq: 1, partsJson: JSON.stringify(rerendered.parts) },
  ]);
  expect(last.errorStubs).toEqual([]);
  expect(h.observed).toEqual([]);
});

test("a book question saves the chapter it was asked in, and reads it back", async () => {
  const h = host();
  await saveConversation("book-chapters", [{ ...user, attachments: undefined, chapterHref: "ch3.xhtml#s2" }]);
  const [{ args }] = h.commits();
  expect(args.events[1].payload).toMatchObject({ messageId: "u1", chapterHref: "ch3.xhtml#s2" });
});

test("messages removed beside the chat leave as events, and a stale view's save does not bring them back", async () => {
  const saved = (id: string, role: "user" | "assistant", seq: number) => ({
    id,
    conversationId: "book-remove",
    role,
    seq,
    content: id,
    createdAt: `2026-09-27T00:00:0${seq}Z`,
  });
  const h = host();
  h.native.answer("ai_chat_load", [saved("u1", "user", 0), saved("a1", "assistant", 1), saved("u2", "user", 2)]);
  await removeConversationMessages("book-remove", ["u1", "a1"]);
  const [{ args }] = h.commits();
  expect(args.events.map((event: any) => [event.type, event.payload.messageId])).toEqual([
    ["aiMessage.removed", "u1"],
    ["aiMessage.removed", "a1"],
  ]);
  expect(args.presentation).toEqual([{ id: "u2", seq: 0 }]);

  // The chat still showed the removed exchange when it saved its next turn.
  const shown = (id: string, role: "user" | "assistant", seq: number): ChatMessage => ({
    id,
    role,
    content: id,
    createdAt: `2026-09-27T00:00:0${seq}Z`,
  });
  await saveConversation("book-remove", [
    shown("u1", "user", 0),
    shown("a1", "assistant", 1),
    shown("u2", "user", 2),
    shown("a2", "assistant", 3),
  ]);
  const next = h.commits()[1]!.args;
  expect(next.events.map((event: any) => [event.type, event.payload.messageId])).toEqual([
    ["aiMessage.appended", "a2"],
  ]);
  expect(next.presentation.map((row: any) => row.id)).toEqual(["u2", "a2"]);
});

const row = (conversationId: string, id: string, role: "user" | "assistant", seq: number) => ({
  id,
  conversationId,
  role,
  seq,
  content: id,
  createdAt: `2026-09-27T00:00:0${seq}Z`,
});
const facts = (args: any) => args.events.map((event: any) => [event.type, event.payload.messageId ?? null]);

test("a save removes what its turn replaced, and leaves alone what a sync merged in and the chat has not read", async () => {
  const h = host();
  const [q, a] = [row("book-merge", "q1", "user", 0), row("book-merge", "a1", "assistant", 1)];
  h.native.answer("ai_chat_load", [q, a]);
  const shown = await loadConversation("book-merge");
  // Another device's question arrives, and the agent reads the conversation before the chat does.
  h.native.answer("ai_chat_load", [q, a, row("book-merge", "peer", "user", 2)]);
  await loadConversation("book-merge");
  const again: ChatMessage = { ...answer, id: "a2", questionId: "q1" };
  await saveConversation("book-merge", [shown[0]!, again], "user", ["a1"]);
  expect(facts(h.commits()[0]!.args)).toEqual([
    ["aiMessage.removed", "a1"],
    ["aiMessage.appended", "a2"],
  ]);
  expect(h.commits()[0]!.args.events[1].payload).toMatchObject({ questionId: "q1" });
});

test("a message another device deleted is not appended again by a chat that still shows it", async () => {
  const h = host();
  const [q, a] = [row("book-gone", "q1", "user", 0), row("book-gone", "a1", "assistant", 1)];
  h.native.answer("ai_chat_load", [q, a]);
  const shown = await loadConversation("book-gone");
  h.native.answer("ai_chat_load", []);
  await loadConversation("book-gone");
  await saveConversation("book-gone", [...shown, { ...user, id: "q2" }]);
  expect(facts(h.commits()[0]!.args)).toEqual([
    ["aiConversation.started", null],
    ["aiMessage.appended", "q2"],
  ]);
});

test("a removal the store refused is still to be saved, and goes with the next save", async () => {
  const h = host();
  h.native.answer("ai_chat_load", [row("book-refused", "q1", "user", 0), row("book-refused", "a1", "assistant", 1)]);
  const [question] = await loadConversation("book-refused");
  expect(isStored("book-refused", [question!])).toBe(true);
  h.native.fail("ai_chat_commit", "db/locked", "synthetic commit failure");
  await expect(saveConversation("book-refused", [question!], "user", ["a1"])).rejects.toMatchObject({
    code: "db/locked",
  });
  expect(isStored("book-refused", [question!])).toBe(false);
  h.native.answer("ai_chat_commit", (args: any) => ({ appended: args.events.length, applied: args.events.length }));
  await saveConversation("book-refused", [question!]);
  expect(facts(h.commits()[1]!.args)).toEqual([["aiMessage.removed", "a1"]]);
  expect(isStored("book-refused", [question!])).toBe(true);
});

test("an exchange deleted before any save took it never reaches the store", async () => {
  const h = host();
  await removeConversationMessages("book-unsaved", ["u1", "a1"]);
  expect(h.commits()).toEqual([]);
  await saveConversation("book-unsaved", [user, answer, { ...user, id: "u2" }]);
  expect(facts(h.commits()[0]!.args)).toEqual([
    ["aiConversation.started", null],
    ["aiMessage.appended", "u2"],
  ]);
});

test("a read that a save overtook is made again", async () => {
  const h = host();
  const [q, a] = [row("book-overtaken", "u1", "user", 0), row("book-overtaken", "a1", "assistant", 1)];
  h.native.answer("ai_chat_load", []);
  await loadConversation("book-overtaken");
  const early = Promise.withResolvers<(typeof q)[]>();
  h.native.answer("ai_chat_load", () => early.promise);
  const reading = loadConversation("book-overtaken");
  await saveConversation("book-overtaken", [user, answer]);
  h.native.answer("ai_chat_load", [q, a]);
  early.resolve([]);
  expect((await reading).map((message) => message.id)).toEqual(["u1", "a1"]);
});

test("a mark on an answer is its own event, its context bounded to what the store keeps", async () => {
  const h = host();
  h.native.answer("commit_events", async (args: any) => ({
    appended: args.events.length,
    applied: args.events.length,
  }));
  const mark = await markAnswer({
    conversationId: "book-marks",
    messageId: "a1",
    quote: "the threshold",
    prefix: "x".repeat(70) + "marks ",
    suffix: " of the woods" + "y".repeat(70),
    start: 76,
    color: "green",
    style: "underline",
  });
  const [commit] = h.native.callsTo("commit_events") as any[];
  expect(commit.events).toHaveLength(1);
  expect(commit.events[0].type).toBe("aiMessage.marked");
  expect(commit.events[0].payload).toEqual({
    markId: mark.id,
    conversationId: "book-marks",
    messageId: "a1",
    quote: "the threshold",
    prefix: mark.prefix,
    suffix: mark.suffix,
    start: 76,
    color: "green",
    style: "underline",
  });
  // Code points, as the store counts them.
  expect(Array.from(mark.prefix)).toHaveLength(ANSWER_MARK_CONTEXT_CHARS);
  expect(mark.prefix.endsWith("marks ")).toBe(true);
  expect(mark.suffix.startsWith(" of the woods")).toBe(true);

  await changeAnswerMark({ ...mark, color: "pink", style: "highlight" });
  const [, change] = h.native.callsTo("commit_events") as any[];
  expect(change.events[0]).toMatchObject({ type: "aiMessage.markChanged" });
  // Only what changed and which mark: its words stay the ones marked.
  expect(change.events[0].payload).toEqual({
    markId: mark.id,
    conversationId: "book-marks",
    messageId: "a1",
    color: "pink",
    style: "highlight",
  });

  await unmarkAnswer(mark);
  const [, , removal] = h.native.callsTo("commit_events") as any[];
  expect(removal.events[0]).toMatchObject({
    type: "aiMessage.unmarked",
    payload: { markId: mark.id, conversationId: "book-marks", messageId: "a1" },
  });
  await expect(
    markAnswer({
      conversationId: "book-marks",
      messageId: "a1",
      quote: "  ",
      prefix: "",
      suffix: "",
      start: 0,
      color: "yellow",
      style: "highlight",
    }),
  ).rejects.toMatchObject({ code: "ui/invalid-target" });
});

const markOn = (conversationId: string, id: string, messageId: string): AnswerMark => ({
  id,
  conversationId,
  messageId,
  quote: "Because",
  prefix: "",
  suffix: ".",
  start: 0,
  color: "blue",
  style: "underline",
  createdAt: "2026-09-27T00:00:05Z",
});
const restores = (h: ReturnType<typeof host>) => h.native.callsTo("ai_chat_restore") as any[];

test("an undone delete puts the exchange back where it was, the same messages with their marks", async () => {
  const h = host();
  const at = (id: string, role: "user" | "assistant", seq: number) => row("book-undo", id, role, seq);
  const all = [at("q1", "user", 0), at("a1", "assistant", 1), at("q2", "user", 2)];
  h.native.answer("ai_chat_load", all);
  h.native.answer("ai_chat_marks", [markOn("book-undo", "k1", "a1"), markOn("book-undo", "k2", "elsewhere")]);
  const deleted = await removeConversationMessages("book-undo", ["q1", "a1"]);

  h.native.answer("ai_chat_load", [at("q2", "user", 0)]);
  await restoreConversation(deleted);
  const [restored] = restores(h);
  expect(facts(restored)).toEqual([
    ["aiMessage.appended", "q1"],
    ["aiMessage.appended", "a1"],
    ["aiMessage.marked", "a1"],
  ]);
  expect(restored.events.map((event: any) => [event.origin, event.createdAt])).toEqual([
    ["user", "2026-09-27T00:00:00Z"],
    ["agent", "2026-09-27T00:00:01Z"],
    ["user", "2026-09-27T00:00:05Z"],
  ]);
  expect(restored.events[2].payload).toMatchObject({
    markId: "k1",
    quote: "Because",
    color: "blue",
    style: "underline",
  });
  expect(restored.presentation.map((item: any) => [item.id, item.seq])).toEqual([
    ["q1", 0],
    ["a1", 1],
    ["q2", 2],
  ]);
  // It is a conversation like any other again: a save neither appends nor drops what came back.
  h.native.answer("ai_chat_load", all);
  const shown = await loadConversation("book-undo");
  await saveConversation("book-undo", [...shown, { ...answer, id: "a2" }]);
  expect(facts(h.commits().at(-1)!.args)).toEqual([["aiMessage.appended", "a2"]]);
  expect(
    h
      .commits()
      .at(-1)!
      .args.presentation.map((item: any) => item.id),
  ).toEqual(["q1", "a1", "q2", "a2"]);
});

test("an undone delete leaves gone what another device deleted meanwhile, and a refused one changes nothing", async () => {
  const h = host();
  const at = (id: string, role: "user" | "assistant", seq: number) => row("book-undo-peer", id, role, seq);
  h.native.answer("ai_chat_load", [at("q1", "user", 0), at("q2", "user", 1), at("q3", "user", 2)]);
  const deleted = await removeConversationMessages("book-undo-peer", ["q2"]);
  // q1 is gone, too, by the time the reader presses Undo.
  h.native.answer("ai_chat_load", [at("q3", "user", 0)]);
  h.native.fail("ai_chat_restore", "db/locked", "synthetic commit failure");
  await expect(restoreConversation(deleted)).rejects.toMatchObject({ code: "db/locked" });
  await saveConversation("book-undo-peer", [
    { ...user, id: "q2" },
    { ...user, id: "q3" },
  ]);
  expect(
    h
      .commits()
      .at(-1)!
      .args.presentation.map((item: any) => item.id),
  ).toEqual(["q3"]);

  h.native.answer("ai_chat_restore", (args: any) => ({ appended: args.events.length, applied: args.events.length }));
  await restoreConversation(deleted);
  expect(facts(restores(h).at(-1))).toEqual([["aiMessage.appended", "q2"]]);
  expect(
    restores(h)
      .at(-1)
      .presentation.map((item: any) => item.id),
  ).toEqual(["q2", "q3"]);
});

test("a thread deleted whole comes back with its title, where it was in the list", async () => {
  const h = host();
  const at = (id: string, role: "user" | "assistant", seq: number) => row("thread-undo", id, role, seq);
  h.native
    .answer("ai_chat_load", [
      at("q1", "user", 0),
      at("a1", "assistant", 1),
      { ...at("e1", "assistant", 2), content: "", error: "network reset" },
    ])
    .answer("ai_chat_list", [
      { id: "thread-undo", title: "On tides", preview: "q1", updatedAt: "2026-09-27T08:00:00.000Z", messageCount: 3 },
    ])
    .answer("commit_events", { appended: 1, applied: 1 });
  const deleted = await deleteConversation("thread-undo");
  h.native.answer("ai_chat_load", []);
  await restoreConversation(deleted);
  const [restored] = restores(h);
  expect(facts(restored)).toEqual([
    ["aiConversation.started", null],
    ["aiMessage.appended", "q1"],
    ["aiMessage.appended", "a1"],
    ["aiConversation.titled", "q1"],
  ]);
  expect(restored).toMatchObject({ conversationId: "thread-undo", updatedAt: "2026-09-27T08:00:00.000Z" });
  expect(restored.events.at(-1).payload.title).toBe("On tides");
  expect(restored.errorStubs.map((item: any) => item.id)).toEqual(["e1"]);
});
