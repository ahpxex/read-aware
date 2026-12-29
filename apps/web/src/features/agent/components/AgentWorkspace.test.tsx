/**
 * The Agent page's conversation as the desktop app runs it: the workspace,
 * transcript and composer, `useBookConversation`, the live-turn store, the
 * conversation store's event diff and its commit, with only the native store
 * answered (`ai_chat_load`, `ai_chat_commit`, `commit_events`) and the model
 * standing in at the chat transport seam (`setChatTransport`). One test runs
 * the real agent runtime and provider client instead, with the provider's
 * HTTP answered natively (`plugin:http|…`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { AppError } from "@read-aware/core";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { httpPluginRequests } from "@tests/helpers/http-plugin";
import { userDomain } from "@/domain";
import { activeGlobalThreadAtom, newGlobalThreadId } from "@/features/ai";
import { composerDraftsAtom, updateComposerDraftAtom } from "@/features/ai/state/composer-drafts";
import { installedPluginsAtom } from "@/features/plugins";
import { conversationCommands } from "@/domain/conversation-control";
import { emitAppEvent, onAppEvent } from "@/platform/app-events";
import { localKV } from "@/platform/local-store";
import { hydrateSecrets, setSecretAsync } from "@/platform/secret-store";
import { createPiChatTransport } from "@/features/ai/agent/pi-chat-transport";
import { AI_CONFIG_KEY, saveAIConfig } from "@/features/ai/lib/ai-config";
import { getChatTransport, setChatTransport } from "@/features/ai/lib/chat-transport";
import { eventually } from "@tests/helpers/eventually";
import type { ChatStreamChunk, ChatTurnRequest } from "@/features/ai/lib/chat-types";
import { threadsPaletteOpenAtom } from "../state/threads-palette";
import { AgentWorkspace } from "./AgentWorkspace";

const original = getChatTransport();
let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // Drafts last for the session: what an earlier test left unsent is not this one's.
  getDefaultStore().set(composerDraftsAtom, new Map());
  // The reader's marks on replies are read with every conversation shown; none here.
  app.native.answer("ai_chat_marks", []);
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

/** A model whose reply is held until the test releases it; a stop ends it, as a real one does. */
function heldModel() {
  const reply = deferred<string>();
  setChatTransport({
    async *sendTurn(_request, signal) {
      const stopped = new Promise<never>((_, reject) =>
        signal?.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError")), { once: true }),
      );
      yield { type: "text", text: await Promise.race([reply.promise, stopped]) } satisfies ChatStreamChunk;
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
  expect(app.document.body.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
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

  await app.screen.findByText("Couldn’t open this conversation");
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
  expect(notice.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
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
  app.native.answer("ai_chat_load", [row("thread-stale-read", 0, "user", "Who wrote it?")]);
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

/** The store's transcripts by conversation, as `ai_chat_load` answers them. */
function transcripts(byId: Record<string, Row[]>) {
  app.native.answer("ai_chat_load", ({ conversationId }: { conversationId: string }) => byId[conversationId] ?? []);
}

async function switchTo(threadId: string) {
  await act(async () => getDefaultStore().set(activeGlobalThreadAtom, threadId));
}

test("a reply still streaming when the reader switches threads lands in its own thread, never in the one switched to", async () => {
  const reply = heldModel();
  const store: Record<string, Row[]> = {
    "thread-novels": [
      row("thread-novels", 0, "user", "Sort the novels by genre"),
      row("thread-novels", 1, "assistant", "Done: three genres."),
    ],
  };
  transcripts(store);
  app.native.answer("ai_chat_commit", accept);
  await openThread("thread-shelf");
  await send("Who wrote Refactoring?");
  await waitUntil(() => app.native.callsTo("ai_chat_commit").length === 1);

  await switchTo("thread-novels");
  expect(await app.screen.findByText("Done: three genres.")).toBeDefined();
  expect(app.screen.queryByText("Who wrote Refactoring?")).toBeNull();
  // The other thread's turn does not show as this one's.
  expect(app.screen.queryByRole("button", { name: "Stop generating" })).toBeNull();

  await reply.settle("Martin Fowler.");
  await waitUntil(() => app.native.callsTo("ai_chat_commit").length === 2);
  expect((app.native.callsTo("ai_chat_commit") as Commit[]).map((commit) => commit.conversationId)).toEqual([
    "thread-shelf",
    "thread-shelf",
  ]);
  expect(app.screen.queryByText("Martin Fowler.")).toBeNull();

  store["thread-shelf"] = [
    row("thread-shelf", 0, "user", "Who wrote Refactoring?"),
    row("thread-shelf", 1, "assistant", "Martin Fowler."),
  ];
  await switchTo("thread-shelf");
  expect(await app.screen.findByText("Martin Fowler.")).toBeDefined();
  expect(app.screen.queryByText("Done: three genres.")).toBeNull();
});

test("switching away and back while a reply streams shows the same turn still streaming, and its reply once done", async () => {
  const reply = heldModel();
  transcripts({});
  app.native.answer("ai_chat_commit", accept);
  await openThread("thread-shelf");
  await send("Who wrote Refactoring?");
  await waitUntil(() => app.native.callsTo("ai_chat_commit").length === 1);

  await switchTo("thread-novels");
  await switchTo("thread-shelf");
  // The question was saved before the switch; the reply is still coming.
  transcripts({ "thread-shelf": [row("thread-shelf", 0, "user", "Who wrote Refactoring?")] });
  expect(await app.screen.findByRole("button", { name: "Stop generating" })).toBeDefined();

  transcripts({
    "thread-shelf": [
      row("thread-shelf", 0, "user", "Who wrote Refactoring?"),
      row("thread-shelf", 1, "assistant", "Martin Fowler."),
    ],
  });
  await reply.settle("Martin Fowler.");
  expect(await app.screen.findByText("Martin Fowler.")).toBeDefined();
  expect(app.screen.getAllByText("Martin Fowler.")).toHaveLength(1);
  expect(app.screen.getAllByText("Who wrote Refactoring?")).toHaveLength(1);
});

test("deleting the open thread while its reply streams stops the turn, then clears it and opens the next thread", async () => {
  const reply = heldModel();
  const today = new Date().toISOString();
  const store: Record<string, Row[]> = {
    "thread-novels": [
      row("thread-novels", 0, "user", "Sort the novels by genre"),
      row("thread-novels", 1, "assistant", "Done: three genres."),
    ],
  };
  transcripts(store);
  app.native.answer("ai_chat_commit", accept);
  app.native.answer("ai_chat_list", () => [
    ...(store["thread-shelf"]
      ? [
          {
            id: "thread-shelf",
            title: "Who wrote Refactoring?",
            updatedAt: today,
            messageCount: 1,
            preview: "Who wrote Refactoring?",
          },
        ]
      : []),
    {
      id: "thread-novels",
      title: "Sort the novels by genre",
      updatedAt: today,
      messageCount: 2,
      preview: "Sort the novels by genre",
    },
  ]);
  await openThread("thread-shelf");
  await send("Who wrote Refactoring?");
  await waitUntil(() => app.native.callsTo("ai_chat_commit").length === 1);
  store["thread-shelf"] = [row("thread-shelf", 0, "user", "Who wrote Refactoring?")];
  app.native.answer("commit_events", (args: Commit) => {
    delete store["thread-shelf"];
    return accept(args);
  });

  await act(async () => getDefaultStore().set(threadsPaletteOpenAtom, true));
  await app.user.click(await app.screen.findByRole("combobox", { name: "Search conversations" }));
  await app.screen.findByRole("option", { name: /Who wrote Refactoring/ });
  await app.user.keyboard("{Shift>}{Delete}{/Shift}");

  await waitUntil(() => getDefaultStore().get(activeGlobalThreadAtom) === "thread-novels");
  expect(await app.screen.findByText("Done: three genres.")).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Stop generating" })).toBeNull();
  // The stopped turn produced nothing to keep; the clear followed it.
  expect(committed()).toEqual([
    ["aiConversation.started", "thread-shelf"],
    ["aiMessage.appended", "Who wrote Refactoring?"],
  ]);
  expect(
    (app.native.callsTo("commit_events") as Commit[]).flatMap((commit) => commit.events.map((event) => event.type)),
  ).toEqual(["aiConversation.cleared"]);
  // A reply arriving now has no turn to land in.
  await reply.settle("Martin Fowler.");
  expect(app.native.callsTo("ai_chat_commit")).toHaveLength(1);
});

test("copying a reply puts its text on the clipboard, and a copy the clipboard refuses says so", async () => {
  transcripts({
    "thread-shelf": [
      row("thread-shelf", 0, "user", "Who wrote Refactoring?"),
      row("thread-shelf", 1, "assistant", "Martin Fowler."),
    ],
  });
  await openThread("thread-shelf");
  await app.screen.findByText("Martin Fowler.");
  const [, copyReply] = app.screen.getAllByRole("button", { name: "Copy message" });

  await app.user.click(copyReply!);
  expect(await app.window.navigator.clipboard.readText()).toBe("Martin Fowler.");

  app.window.navigator.clipboard.writeText = () =>
    Promise.reject(new DOMException("Document is not focused", "NotAllowedError"));
  await app.user.click(copyReply!);

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn’t copy the message");
  expect(toast.textContent).not.toContain("not focused");
});

/** A model that fails every turn with `error`, recording what it was asked. */
function failingModel(error: unknown): ChatTurnRequest[] {
  const requests: ChatTurnRequest[] = [];
  setChatTransport({
    // oxlint-disable-next-line require-yield -- fails before its first chunk, as a refused request does
    async *sendTurn(request) {
      requests.push(request);
      throw error;
    },
  });
  return requests;
}

test("a turn the provider refuses for a bad key points at Settings and offers no retry that would fail the same way", async () => {
  failingModel(new AppError("ai/auth", "401 invalid x-api-key", { retryable: false }));
  transcripts({});
  app.native.answer("ai_chat_commit", accept);
  await openThread("thread-auth");

  await send("Who wrote Refactoring?");

  const row = await app.screen.findByRole("alert");
  expect(row.textContent).toContain("The AI provider rejected the API key. Check it in Settings.");
  expect(row.textContent).not.toContain("invalid x-api-key");
  expect(app.screen.getByRole("button", { name: "Open settings" })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("a failed turn keeps its reason in the store, so read back it still points at its fix", async () => {
  failingModel(new AppError("ai/auth", "401 invalid x-api-key", { retryable: false }));
  transcripts({});
  app.native.answer("ai_chat_commit", accept);
  await openThread("thread-auth-stored");
  await send("Who wrote Refactoring?");
  await app.screen.findByRole("alert");

  const [stub] = (app.native.callsTo("ai_chat_commit").at(-1) as { errorStubs: Array<Record<string, unknown>> })
    .errorStubs;
  expect(stub).toMatchObject({ role: "assistant", errorCode: "ai/auth" });

  // The conversation is read back (a sync pull landed), stub and all.
  transcripts({
    "thread-auth-stored": [row("thread-auth-stored", 0, "user", "Who wrote Refactoring?"), { ...stub, seq: 1 } as Row],
  });
  await act(async () => emitAppEvent("conversations-changed", {}, "system"));

  await waitUntil(() => app.native.callsTo("ai_chat_load").length === 2);
  const notice = await app.screen.findByRole("alert");
  expect(notice.textContent).toContain("The AI provider rejected the API key. Check it in Settings.");
  expect(app.screen.getByRole("button", { name: "Open settings" })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("a turn that failed for a passing reason retries the same question as a retry", async () => {
  const requests = failingModel(new AppError("ai/rate-limited", "429 slow down", { retryable: true }));
  transcripts({});
  app.native.answer("ai_chat_commit", accept);
  await openThread("thread-limited");
  await send("Who wrote Refactoring?");
  const row = await app.screen.findByRole("alert");
  expect(row.textContent).toContain("The AI provider is limiting requests right now.");

  model(() => "Martin Fowler.");
  await app.user.click(app.screen.getByRole("button", { name: "Retry" }));

  expect(await app.screen.findByText("Martin Fowler.")).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
  expect(requests).toHaveLength(1);
});

test("opening a thread the store cannot remember goes back to the open one and reports the failed write", async () => {
  transcripts({
    "thread-shelf": [row("thread-shelf", 0, "user", "Who wrote Refactoring?")],
    "thread-novels": [row("thread-novels", 0, "user", "Sort the novels by genre")],
  });
  await openThread("thread-shelf");
  await app.screen.findByText("Who wrote Refactoring?");
  const failures: unknown[] = [];
  const off = onAppEvent("local-write-failed", (event) => failures.push(event));
  app.native.fail("set_kv_batch", "db/locked", "database is locked");

  await switchTo("thread-novels");

  await waitUntil(() => getDefaultStore().get(activeGlobalThreadAtom) === "thread-shelf");
  expect(await app.screen.findByText("Who wrote Refactoring?")).toBeDefined();
  expect(app.screen.queryByText("Sort the novels by genre")).toBeNull();
  expect(failures).toHaveLength(1);
  off();
});

/**
 * The reply's save, held: the question's save is taken at once, the reply's
 * waits until the returned function is called, as a slow database does.
 */
function holdReplySave(): () => Promise<void> {
  const save = deferred<void>();
  let saves = 0;
  app.native.answer("ai_chat_commit", async (args: Commit) => {
    if (++saves === 2) await save.promise;
    return accept(args);
  });
  return () => save.settle();
}

test("Regenerate pressed while the reply is still being saved regenerates once the save lands", async () => {
  const requests = model((request) => (request.reset ? "Kent Beck and Martin Fowler." : "Martin Fowler."));
  transcripts({});
  const releaseSave = holdReplySave();
  await openThread("thread-regenerate");
  await send("Who wrote Refactoring?");
  await app.screen.findByText("Martin Fowler.");

  await app.user.click(app.screen.getByRole("button", { name: "Regenerate response" }));
  await releaseSave();

  expect(await app.screen.findByText("Kent Beck and Martin Fowler.")).toBeDefined();
  expect(requests.map((request) => [request.message.content, request.reset])).toEqual([
    ["Who wrote Refactoring?", false],
    ["Who wrote Refactoring?", true],
  ]);
});

test("an edit sent while the reply is still being saved is answered once the save lands", async () => {
  const requests = model((request) => (request.message.content === "Who wrote it?" ? "Martin Fowler." : "In 1999."));
  transcripts({});
  const releaseSave = holdReplySave();
  await openThread("thread-edit");
  await send("Who wrote it?");
  await app.screen.findByText("Martin Fowler.");

  await app.user.click(app.screen.getByRole("button", { name: "Edit message" }));
  const editor = app.screen.getByRole("textbox", { name: "Edit your message" });
  await app.user.clear(editor);
  await app.user.type(editor, "When was it published?{Enter}");
  // The edit is taken: the editor closes at once.
  expect(app.screen.queryByRole("textbox", { name: "Edit your message" })).toBeNull();
  await releaseSave();

  expect(await app.screen.findByText("In 1999.")).toBeDefined();
  expect(requests.map((request) => request.message.content)).toEqual(["Who wrote it?", "When was it published?"]);
});

test("two thread choices the store refuses in turn go back to the thread it holds, not the first choice", async () => {
  transcripts({
    "thread-shelf": [row("thread-shelf", 0, "user", "Who wrote Refactoring?")],
    "thread-novels": [row("thread-novels", 0, "user", "Sort the novels by genre")],
    "thread-poems": [row("thread-poems", 0, "user", "Find the sonnets")],
  });
  await openThread("thread-shelf");
  await app.screen.findByText("Who wrote Refactoring?");
  // Each save of the choice waits until the test refuses it, as a busy database does.
  const refusals: Array<() => void> = [];
  app.native.answer(
    "set_kv_batch",
    () => new Promise((_, reject) => refusals.push(() => reject({ code: "db/locked", message: "database is locked" }))),
  );
  const off = onAppEvent("local-write-failed", () => {});

  await switchTo("thread-novels");
  await switchTo("thread-poems");
  // The saves run one after another: the second starts once the first is refused.
  await eventually(() => expect(refusals).toHaveLength(1));
  await act(async () => refusals.shift()!());
  await eventually(() => expect(refusals).toHaveLength(1));
  await act(async () => refusals.shift()!());

  await waitUntil(() => getDefaultStore().get(activeGlobalThreadAtom) === "thread-shelf");
  expect(await app.screen.findByText("Who wrote Refactoring?")).toBeDefined();
  expect(app.screen.queryByText("Sort the novels by genre")).toBeNull();
  off();
});

/**
 * The provider's HTTP as the native client answers it (`plugin:http|…`):
 * every request gets `status` and the JSON `body`.
 */
function providerAnswers(status: number, body: unknown) {
  const bytes = [...new TextEncoder().encode(JSON.stringify(body))];
  const unread = new Map<number, boolean>();
  let rid = 0;
  app.native
    .answer("plugin:http|fetch", () => ++rid)
    .answer("plugin:http|fetch_send", ({ rid: request }: { rid: number }) => {
      unread.set(request + 1000, true);
      return { status, statusText: "", url: "https://api.openai.com/v1/responses", headers: [], rid: request + 1000 };
    })
    // A chunk ends with 0; a lone 1 ends the body.
    .answer("plugin:http|fetch_read_body", ({ rid: response }: { rid: number }) => {
      if (!unread.get(response)) return [1];
      unread.set(response, false);
      return [...bytes, 0];
    })
    .answer("plugin:http|fetch_cancel_body", null);
}

test("a key the provider echoes in its refusal reaches neither the log nor the stored failure", async () => {
  const key = "sk-proj-Zq7vXr3LmN9pK2wB8tY4uH6jE1cA5dF0gS";
  // The device's credentials and AI configuration, as Settings saves them.
  app.native
    .answer("secret_keys", [])
    .answer("secret_set", null)
    .answer("secret_delete", null)
    .answer("set_kv", null)
    .answer("delete_kv", null);
  await hydrateSecrets();
  saveAIConfig({ provider: "openai", apiKey: key, model: "gpt-4o-mini" });
  setChatTransport(createPiChatTransport());
  // What the agent reads before it asks the model: an empty profile, library and memory.
  app.native
    .answer("profile_initialize", { migrated: false, snapshot: { summary: null, revision: "profile" } })
    .answer("profile_context", { profile: { summary: null, revision: "profile" }, derived: null, sourceConditions: [] })
    .answer("library_counts", { books: 0, collections: {} })
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] })
    .answer("memories_page", { items: [], offset: 0, nextOffset: null, total: 0, revision: "memories" });
  // OpenAI refuses the key and quotes it back, with the header it was sent.
  providerAnswers(401, {
    error: {
      message: `Incorrect API key provided: ${key}. Authorization: Bearer ${key}`,
      type: "invalid_request_error",
      code: "invalid_api_key",
    },
  });
  transcripts({});
  app.native.answer("ai_chat_commit", accept);
  try {
    await openThread("thread-echo");

    await send("Who wrote Refactoring?");

    const notice = await app.screen.findByRole("alert");
    expect(notice.textContent).toContain("The AI provider rejected the API key. Check it in Settings.");
    const [stub] = (app.native.callsTo("ai_chat_commit").at(-1) as { errorStubs: Array<{ error: string }> }).errorStubs;
    // The stored failure keeps the provider's reason, not the key.
    expect(stub!.error).toContain("Incorrect API key provided");
    const failure = await eventually(() => {
      const line = app.native.logs.find((log) => log.message.includes("chat turn failed"));
      if (!line) throw new Error("the failure is not logged yet");
      return line;
    });
    expect(failure.message).toContain("Incorrect API key provided");
    for (const text of [stub!.error, ...app.native.logs.map((log) => log.message)]) {
      expect(text).not.toContain(key.slice(0, 8));
      expect(text).not.toContain(key.slice(-12));
    }
  } finally {
    // Module state outlives the test: take the credential and configuration away again.
    await setSecretAsync("ai-api-key.openai", "");
    await localKV.removeItemAsync(AI_CONFIG_KEY);
  }
});

test("a saved key the store could not read at launch is a passing failure with a retry, not AI left unset, and the retry reads it again", async () => {
  const key = "sk-proj-Hm4Tq8Wz2Rk6Yb1Nc9Vx3Pd7Lf5Js0Ga";
  // The key is saved, but the store is busy when the app reads it at launch.
  app.native
    .answer("secret_keys", ({ prefix }: { prefix: string }) => (prefix === "ai-api-key" ? ["ai-api-key.openai"] : []))
    .fail("secret_get", "db/locked", "database is locked")
    .answer("secret_delete", null)
    .answer("set_kv", null)
    .answer("delete_kv", null);
  await hydrateSecrets();
  saveAIConfig({ provider: "openai", apiKey: "", model: "gpt-4o-mini" });
  setChatTransport(createPiChatTransport());
  transcripts({});
  app.native.answer("ai_chat_commit", accept);
  try {
    await openThread("thread-unread-key");

    await send("Who wrote Refactoring?");

    const notice = await app.screen.findByRole("alert");
    expect(notice.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
    expect(notice.textContent).not.toContain("isn’t set up");
    expect(notice.textContent).not.toContain("database is locked");
    // The turn asked the store again before it gave up on the key.
    expect(app.native.callsTo("secret_get")).toHaveLength(2);

    // The store answers now; the retry reads the key and reaches the provider with it.
    app.native
      .answer("secret_get", ({ key: slot }: { key: string }) => (slot === "ai-api-key.openai" ? key : null))
      .answer("profile_initialize", { migrated: false, snapshot: { summary: null, revision: "profile" } })
      .answer("profile_context", {
        profile: { summary: null, revision: "profile" },
        derived: null,
        sourceConditions: [],
      })
      .answer("library_counts", { books: 0, collections: {} })
      .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] })
      .answer("memories_page", { items: [], offset: 0, nextOffset: null, total: 0, revision: "memories" });
    providerAnswers(401, { error: { message: "Incorrect API key provided.", code: "invalid_api_key" } });
    await app.user.click(app.screen.getByRole("button", { name: "Retry" }));

    await eventually(() =>
      expect(app.screen.getByRole("alert").textContent).toContain(
        "The AI provider rejected the API key. Check it in Settings.",
      ),
    );
    const [request] = httpPluginRequests(app.native);
    expect(request!.headers).toContainEqual(["authorization", `Bearer ${key}`]);
  } finally {
    // Module state outlives the test: take the credential and configuration away again.
    await setSecretAsync("ai-api-key.openai", "");
    await localKV.removeItemAsync(AI_CONFIG_KEY);
  }
});

/** Waits for the page to reach a state no single query names. */
const waitUntil = (condition: () => boolean) => eventually(() => expect(condition()).toBe(true));

test("a proposed message still offered after the conversation is read again unchanged is sent when accepted", async () => {
  const requests = model(() => "In 1999.");
  const transcript = [
    row("thread-proposal", 0, "user", "Who wrote Refactoring?"),
    row("thread-proposal", 1, "assistant", "Martin Fowler."),
  ];
  transcripts({ "thread-proposal": transcript });
  app.native.answer("ai_chat_commit", accept);
  await openThread("thread-proposal");
  await app.screen.findByText("Martin Fowler.");
  await act(async () => {
    await conversationCommands("agent").requestTurn({
      target: { kind: "global", id: "thread-proposal" },
      action: "send",
      text: "When was it published?",
    });
  });
  await app.screen.findByRole("region", { name: "Send proposed message" });

  // The thread's summary or title landed: the conversation is read again, and
  // the store holds what it held.
  await act(async () => emitAppEvent("conversations-changed", {}, "agent"));
  await waitUntil(() => app.native.callsTo("ai_chat_load").length === 2);
  await app.user.click(app.screen.getByRole("button", { name: "Send proposed message" }));

  expect(await app.screen.findByText("In 1999.")).toBeDefined();
  expect(requests.map((request) => request.message.content)).toEqual(["When was it published?"]);
  expect(app.screen.queryByRole("status")).toBeNull();
});

test("a message a plugin proposes names the plugin, not its id", async () => {
  transcripts({ "thread-plugin-proposal": [row("thread-plugin-proposal", 0, "user", "Who wrote Refactoring?")] });
  getDefaultStore().set(installedPluginsAtom, [
    {
      manifest: { id: "word-count", name: "Word Count", version: "1.0.0", schemaVersion: 1, requires: {} },
      enabled: true,
    },
  ]);
  try {
    await openThread("thread-plugin-proposal");
    await app.screen.findByText("Who wrote Refactoring?");

    await act(async () => {
      await conversationCommands("plugin:word-count").requestTurn({
        target: { kind: "global", id: "thread-plugin-proposal" },
        action: "draft",
        text: "Count the words in chapter one",
      });
    });

    const proposal = await app.screen.findByRole("region", { name: "Use draft" });
    expect(proposal.textContent).toContain("Word Count");
    expect(proposal.textContent).not.toContain("plugin:word-count");
  } finally {
    getDefaultStore().set(installedPluginsAtom, []);
  }
});

/** A thread as `ai_chat_list` lists it: its first question is both its preview and, here, its title. */
const summary = (id: string, title: string) => ({ id, title, updatedAt: at, messageCount: 2, preview: title });
/** The two threads the draft tests move between, read from the store and listed in the palette. */
function waldenAndDune(prefix: string) {
  const walden = `thread-${prefix}-walden`;
  const dune = `thread-${prefix}-dune`;
  const store: Record<string, Row[]> = {
    [walden]: [row(walden, 0, "user", "Where is Walden Pond?"), row(walden, 1, "assistant", "In Concord.")],
    [dune]: [row(dune, 0, "user", "Who is Paul?"), row(dune, 1, "assistant", "The heir to Arrakis.")],
  };
  transcripts(store);
  app.native.answer("ai_chat_list", () => [
    ...(store[walden] ? [summary(walden, "Where is Walden Pond?")] : []),
    summary(dune, "Who is Paul?"),
  ]);
  return { walden, dune, store };
}

const composer = async () => (await app.screen.findByRole("textbox", { name: "Message" })) as HTMLTextAreaElement;

/** Open a thread from the palette the header's Threads button opens, as the reader does. */
async function pickThread(title: RegExp, shows: string) {
  await act(async () => getDefaultStore().set(threadsPaletteOpenAtom, true));
  await app.user.click(await app.screen.findByRole("option", { name: title }));
  expect(await app.screen.findByText(shows)).toBeDefined();
}

test("each thread keeps its own unsent draft: the thread switched to shows its own, and switching back finds it", async () => {
  // jsdom keeps no object URLs: a staged image's preview is named, never fetched.
  app.window.URL.createObjectURL = () => "blob:preview";
  app.window.URL.revokeObjectURL = () => {};
  app.native.answer("web_image_cache_get", () => new Uint8Array([1, 0x89, 0x50, 0x4e, 0x47]).buffer);
  const { walden } = waldenAndDune("switch");
  await openThread(walden);
  await app.screen.findByText("In Concord.");
  await app.user.type(await composer(), "And how deep is it");
  // An image staged with the question. jsdom cannot decode an image file, so
  // the test stages it as the file picker's staging leaves it.
  await act(async () =>
    getDefaultStore().set(updateComposerDraftAtom, { kind: "global", id: walden }, (draft) => ({
      ...draft,
      images: [{ kind: "image", cacheKey: "a".repeat(64), name: "Map of the pond" }],
    })),
  );
  expect(await app.screen.findByRole("img", { name: "Map of the pond" })).toBeDefined();

  await pickThread(/Who is Paul/, "The heir to Arrakis.");
  expect((await composer()).value).toBe("");
  expect(app.screen.queryByRole("img", { name: "Map of the pond" })).toBeNull();
  await app.user.type(await composer(), "Who are the Fremen");

  await pickThread(/Where is Walden Pond/, "In Concord.");
  expect((await composer()).value).toBe("And how deep is it");
  expect(await app.screen.findByRole("img", { name: "Map of the pond" })).toBeDefined();

  await pickThread(/Who is Paul/, "The heir to Arrakis.");
  expect((await composer()).value).toBe("Who are the Fremen");

  // A new conversation (the header's New conversation) starts empty.
  await switchTo(newGlobalThreadId());
  await waitUntil(() => app.screen.queryByText("The heir to Arrakis.") === null);
  expect((await composer()).value).toBe("");
});

test("sending clears only the sent thread's draft", async () => {
  const requests = model(() => "Desert people.");
  app.native.answer("ai_chat_commit", accept);
  const { walden, dune } = waldenAndDune("send");
  await openThread(walden);
  await app.screen.findByText("In Concord.");
  await app.user.type(await composer(), "And how deep is it");

  await pickThread(/Who is Paul/, "The heir to Arrakis.");
  await send("Who are the Fremen?");

  expect(await app.screen.findByText("Desert people.")).toBeDefined();
  expect(requests.map((request) => request.message.content)).toEqual(["Who are the Fremen?"]);
  expect((app.native.callsTo("ai_chat_commit") as Commit[]).map((commit) => commit.conversationId)).toContain(dune);
  expect((await composer()).value).toBe("");

  await pickThread(/Where is Walden Pond/, "In Concord.");
  expect((await composer()).value).toBe("And how deep is it");
});

test("deleting a thread drops its draft; a delete the store refuses keeps it", async () => {
  const { walden, store } = waldenAndDune("delete");
  await openThread(walden);
  await app.screen.findByText("In Concord.");
  await app.user.type(await composer(), "And how deep is it");
  await pickThread(/Who is Paul/, "The heir to Arrakis.");
  await app.user.type(await composer(), "Who are the Fremen");

  const deleteWalden = async () => {
    await act(async () => getDefaultStore().set(threadsPaletteOpenAtom, true));
    await app.user.type(await app.screen.findByRole("combobox", { name: "Search conversations" }), "Walden");
    await app.screen.findByRole("option", { name: /Where is Walden Pond/ });
    await app.user.keyboard("{Shift>}{Delete}{/Shift}");
  };

  app.native.fail("commit_events", "db/locked", "database is locked");
  await deleteWalden();
  expect((await app.screen.findByRole("status")).textContent).toContain(
    "ReadAware is busy with your library. Try again in a moment.",
  );
  // The palette stays open on a delete: the thread is still listed, and opened its draft is there.
  await pickThread(/Where is Walden Pond/, "In Concord.");
  expect((await composer()).value).toBe("And how deep is it");

  await pickThread(/Who is Paul/, "The heir to Arrakis.");
  app.native.answer("commit_events", (args: Commit) => {
    delete store[walden];
    return accept(args);
  });
  await deleteWalden();
  await waitUntil(() => app.screen.queryByRole("option", { name: /Where is Walden Pond/ }) === null);
  await app.user.keyboard("{Escape}");
  await waitUntil(() => !getDefaultStore().get(threadsPaletteOpenAtom));
  // The thread switched away from keeps its own draft.
  expect((await composer()).value).toBe("Who are the Fremen");

  // Opened again (a link to it, say), the deleted thread has nothing left unsent.
  await switchTo(walden);
  await waitUntil(() => app.screen.queryByText("The heir to Arrakis.") === null);
  expect((await composer()).value).toBe("");
});
