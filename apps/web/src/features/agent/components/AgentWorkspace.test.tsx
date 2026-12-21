/**
 * The Agent page's conversation as the desktop app runs it: the workspace,
 * transcript and composer, `useBookConversation`, the live-turn store, the
 * conversation store's event diff and its commit, with only the native store
 * answered (`ai_chat_load`, `ai_chat_commit`, `commit_events`) and the model
 * standing in at the chat transport seam (`setChatTransport`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { userDomain } from "@/domain";
import { activeGlobalThreadAtom } from "@/features/ai";
import { emitAppEvent } from "@/platform/app-events";
import { getChatTransport, setChatTransport } from "@/features/ai/lib/chat-transport";
import type { ChatStreamChunk, ChatTurnRequest } from "@/features/ai/lib/chat-types";
import { AgentWorkspace } from "./AgentWorkspace";

const original = getChatTransport();
let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // jsdom lays nothing out and has no element scrolling; the transcript's
  // scroll policy is covered by its own hook tests and stories.
  app.window.HTMLElement.prototype.scrollTo = () => {};
});
afterEach(async () => {
  setChatTransport(original);
  await app.cleanup();
});

const at = "2026-12-21T09:00:00.000Z";
type Row = { id: string; conversationId: string; role: string; seq: number; content: string; createdAt: string };
const row = (conversationId: string, seq: number, role: "user" | "assistant", content: string): Row => ({
  id: `${conversationId}-${seq}`,
  conversationId,
  role,
  seq,
  content,
  createdAt: at,
});

type Commit = { conversationId: string; events: Array<{ type: string; payload: Record<string, unknown> }> };
/** The store takes a save: it applies every event. */
const accept = (args: Commit) => ({ appended: args.events.length, applied: args.events.length });
/** The store refuses a save as a busy database does. */
const refuse = () => {
  throw { code: "db/locked", message: "database is locked" };
};
/** The events the saves committed: a message by its text, anything else by its conversation. */
const committed = () =>
  (app.native.callsTo("ai_chat_commit") as Commit[]).flatMap((commit) =>
    commit.events.map((event) => [event.type, event.payload.content ?? event.payload.conversationId]),
  );

/** A model that answers each turn with `reply(request)`. */
function model(reply: (request: ChatTurnRequest) => string): ChatTurnRequest[] {
  const requests: ChatTurnRequest[] = [];
  setChatTransport({
    async *sendTurn(request) {
      requests.push(request);
      yield { type: "text", text: reply(request) } satisfies ChatStreamChunk;
    },
  });
  return requests;
}

/** A promise the test settles when it chooses: a native answer or a reply arriving late. */
function deferred<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (settle = resolve));
  return { promise, settle: (value: T) => act(async () => settle(value)) };
}

/** A model whose reply is held until the test releases it. */
function heldModel() {
  const reply = deferred<string>();
  setChatTransport({
    async *sendTurn() {
      yield { type: "text", text: await reply.promise } satisfies ChatStreamChunk;
    },
  });
  return reply;
}

async function openThread(threadId: string) {
  getDefaultStore().set(activeGlobalThreadAtom, threadId);
  await app.render(<AgentWorkspace />);
}

test("a conversation the store cannot read is an error with a retry, never an empty chat or an endless spinner", async () => {
  app.native.fail("ai_chat_load", "db/locked", "database is locked");
  await openThread("thread-shelf");

  const retry = await app.screen.findByRole("button", { name: "Try again" });
  expect(app.document.body.textContent).toContain("The local database is busy. Try again in a moment.");
  expect(app.document.body.textContent).not.toContain("database is locked");
  expect(app.screen.queryByRole("status", { name: "Loading conversation" })).toBeNull();
  // Nothing can be sent into a conversation that could not be read.
  await app.user.type(app.screen.getByRole("textbox", { name: "Message" }), "And who else?");
  expect((app.screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);

  app.native.answer("ai_chat_load", [
    row("thread-shelf", 0, "user", "Who wrote Refactoring?"),
    row("thread-shelf", 1, "assistant", "Martin Fowler."),
  ]);
  await app.user.click(retry);

  expect(await app.screen.findByText("Who wrote Refactoring?")).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect((app.screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
});

test("a conversation whose read cannot succeed by retrying offers no retry", async () => {
  app.native.fail("ai_chat_load", "db/error", "database disk image is malformed");
  await openThread("thread-shelf");

  await app.screen.findByText("Couldn't open this conversation");
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(app.document.body.textContent).not.toContain("malformed");
});

async function send(text: string) {
  await app.user.type(await app.screen.findByRole("textbox", { name: "Message" }), `${text}{Enter}`);
}

test("a reply the store refuses stays on screen marked as not saved, and saving it again commits it", async () => {
  model(() => "Martin Fowler wrote it.");
  app.native.answer("ai_chat_load", []);
  const saves = [accept, refuse];
  app.native.answer("ai_chat_commit", (args: Commit) => (saves.shift() ?? accept)(args));
  await openThread("thread-unsaved");

  await send("Who wrote Refactoring?");

  const notice = await app.screen.findByRole("alert");
  expect(notice.textContent).toContain("Not saved yet");
  expect(notice.textContent).toContain("The local database is busy. Try again in a moment.");
  expect(notice.textContent).not.toContain("database is locked");
  expect(await app.screen.findByText("Martin Fowler wrote it.")).toBeDefined();
  expect(committed()).toEqual([
    ["aiConversation.started", "thread-unsaved"],
    ["aiMessage.appended", "Who wrote Refactoring?"],
    ["aiMessage.appended", "Martin Fowler wrote it."],
  ]);

  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));

  await waitUntil(() => app.screen.queryByRole("alert") === null);
  // The same reply, committed once more: the refused save left nothing behind.
  expect(committed().slice(3)).toEqual([["aiMessage.appended", "Martin Fowler wrote it."]]);
  expect(app.screen.getByText("Martin Fowler wrote it.")).toBeDefined();
});

test("a reply left unsaved is carried into the next question's save", async () => {
  const requests = model((request) => (request.message.content === "Who wrote it?" ? "Martin Fowler." : "In 1999."));
  app.native.answer("ai_chat_load", []);
  const saves = [accept, refuse];
  app.native.answer("ai_chat_commit", (args: Commit) => (saves.shift() ?? accept)(args));
  await openThread("thread-carried");
  await send("Who wrote it?");
  await app.screen.findByRole("alert");

  await send("When?");

  expect(await app.screen.findByText("In 1999.")).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
  // The model was given the unsaved reply as history, and the next save
  // carried it to the store before the new question.
  expect(requests[1]!.history.map((message) => message.content)).toEqual(["Who wrote it?", "Martin Fowler."]);
  expect(committed().slice(3)).toEqual([
    ["aiMessage.appended", "Martin Fowler."],
    ["aiMessage.appended", "When?"],
    ["aiMessage.appended", "In 1999."],
  ]);
});

test("a change elsewhere does not replace an unsaved reply with the store's transcript; it is read once the reply is saved", async () => {
  model(() => "Martin Fowler.");
  app.native.answer("ai_chat_load", []);
  const saves = [accept, refuse];
  app.native.answer("ai_chat_commit", (args: Commit) => (saves.shift() ?? accept)(args));
  await openThread("thread-deferred");
  await send("Who wrote it?");
  await app.screen.findByRole("alert");
  const reads = app.native.callsTo("ai_chat_load").length;

  // A sync pull landed: the store's transcript lacks the unsaved reply.
  await act(async () => emitAppEvent("conversations-changed", {}, "system"));

  expect(app.native.callsTo("ai_chat_load")).toHaveLength(reads);
  expect(app.screen.getByText("Martin Fowler.")).toBeDefined();

  app.native.answer("ai_chat_load", [
    row("thread-deferred", 0, "user", "Who wrote it?"),
    row("thread-deferred", 1, "assistant", "Martin Fowler."),
    row("thread-deferred", 2, "user", "Asked on the other device"),
  ]);
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));

  expect(await app.screen.findByText("Asked on the other device")).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("clearing a conversation takes its unsaved reply with it", async () => {
  model(() => "Martin Fowler.");
  app.native.answer("ai_chat_load", []);
  const saves = [accept, refuse];
  app.native.answer("ai_chat_commit", (args: Commit) => (saves.shift() ?? accept)(args));
  await openThread("thread-cleared");
  await send("Who wrote it?");
  await app.screen.findByRole("alert");
  app.native.answer("commit_events", (args: Commit) => accept(args));

  await act(async () => {
    await userDomain.conversations.commands.clear({ kind: "global", id: "thread-cleared" });
  });

  expect(app.native.callsTo("commit_events").flatMap((commit) => (commit as Commit).events.map((e) => e.type))).toEqual(
    ["aiConversation.cleared"],
  );
  await waitUntil(() => app.screen.queryByText("Martin Fowler.") === null);
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("a read of the store that started before a save and lands after it does not make the next save repeat it", async () => {
  const reply = heldModel();
  app.native.answer("ai_chat_load", []);
  app.native.answer("ai_chat_commit", accept);
  await openThread("thread-stale-read");
  // A change elsewhere starts a read; the store answers it late, with what it
  // held before the question below was saved.
  const stale = deferred<Row[]>();
  app.native.answer("ai_chat_load", () => stale.promise);
  await act(async () => emitAppEvent("conversations-changed", {}, "system"));

  await send("Who wrote it?");
  await waitUntil(() => app.native.callsTo("ai_chat_commit").length === 1);
  await stale.settle([]);
  // From here the store holds what was saved; the deferred re-read reads it.
  app.native.answer("ai_chat_load", [
    row("thread-stale-read", 0, "user", "Who wrote it?"),
    row("thread-stale-read", 1, "assistant", "Martin Fowler."),
  ]);
  await reply.settle("Martin Fowler.");

  expect(await app.screen.findByText("Martin Fowler.")).toBeDefined();
  // Each fact committed once: the question is not appended again, nor the
  // conversation started twice.
  expect(committed()).toEqual([
    ["aiConversation.started", "thread-stale-read"],
    ["aiMessage.appended", "Who wrote it?"],
    ["aiMessage.appended", "Martin Fowler."],
  ]);
});

/** Waits for the page to reach a state no single query names. */
async function waitUntil(condition: () => boolean) {
  for (let tries = 0; tries < 100 && !condition(); tries++) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(condition()).toBe(true);
}
