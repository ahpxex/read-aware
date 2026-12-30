/**
 * How the reader's chat shows a tool call that did not finish: the panel, its
 * transcript and activity trace, `useBookConversation` and the conversation
 * store's commit and load, with only the native store answered
 * (`ai_chat_load`, `ai_chat_commit`) and the model standing in at the chat
 * transport seam (`setChatTransport`). A failed call says "Failed" and why in
 * the app's words; a call the turn stopped says "Interrupted"; neither passes
 * for done, live, saved or read back.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { BookChatPanel } from "@tests/helpers/book-chat-panel";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { getChatTransport, setChatTransport } from "../lib/chat-transport";
import type { ChatAssistantPart, ChatStreamChunk } from "../lib/chat-types";
import { askAiAdoptedIdAtom, askAiRequestAtom } from "../state/chat-intent";

const original = getChatTransport();
let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // The reader's marks on replies are read with every conversation shown; none here.
  app.native.answer("ai_chat_marks", []);
  app.window.HTMLElement.prototype.scrollTo = () => {};
  getDefaultStore().set(askAiRequestAtom, null);
  getDefaultStore().set(askAiAdoptedIdAtom, null);
});
afterEach(async () => {
  setChatTransport(original);
  await app.cleanup();
});

type Commit = {
  conversationId: string;
  events: Array<{ type: string; payload: Record<string, unknown> }>;
  presentation: Array<{ id: string; seq: number; partsJson?: string }>;
};
const accept = (args: Commit) => ({ appended: args.events.length, applied: args.events.length });

/** The tool parts the last commit saved with the reply. */
function savedTools(): ChatAssistantPart[] {
  const commit = app.native.callsTo("ai_chat_commit").at(-1) as Commit | undefined;
  const parts = commit?.presentation.flatMap((row) =>
    row.partsJson ? (JSON.parse(row.partsJson) as ChatAssistantPart[]) : [],
  );
  return (parts ?? []).filter((part) => part.type === "tool");
}

async function ask(question: string) {
  await app.user.type(await app.screen.findByRole("textbox", { name: "Message" }), `${question}{Enter}`);
}

test("a failed call says Failed and why in the app's words, beside a call that finished", async () => {
  setChatTransport({
    async *sendTurn() {
      yield {
        type: "tool",
        phase: "start",
        id: "notes",
        tool: "get_annotations",
        input: "{}",
      } satisfies ChatStreamChunk;
      yield { type: "tool", phase: "end", id: "notes", outcome: "done", output: '{ "annotations": [] }' };
      yield {
        type: "tool",
        phase: "start",
        id: "search",
        tool: "search_book_text",
        detail: "deliberate practice",
        input: '{ "queries": ["deliberate practice"] }',
      };
      yield {
        type: "tool",
        phase: "end",
        id: "search",
        outcome: "failed",
        errorCode: "library/content-unavailable",
        output: "[library/content-unavailable] chapter cache missing for walden",
      };
      yield { type: "text", text: "I could not search the book this time." };
    },
  });
  app.native.answer("ai_chat_load", []).answer("ai_chat_commit", accept);
  await app.render(<BookChatPanel bookId="walden" bookTitle="Walden" />);
  await ask("Where does he write about practice?");
  await app.screen.findByText("I could not search the book this time.");

  await app.user.click(await app.screen.findByRole("button", { name: "2 tool calls · 1 failed" }));
  // The finished call says nothing more than its name.
  expect(await app.screen.findByRole("button", { name: "Reading your highlights" })).toBeDefined();
  await app.user.click(app.screen.getByRole("button", { name: "Searching the text · deliberate practice · Failed" }));
  expect(await app.screen.findByText("This book’s content isn’t available on this device.")).toBeDefined();
  expect(app.screen.queryByText(/chapter cache missing/)).toBeNull();

  await eventually(() =>
    expect(savedTools()).toMatchObject([
      { tool: "get_annotations", state: "done" },
      { tool: "search_book_text", state: "error", errorCode: "library/content-unavailable" },
    ]),
  );
});

test("a call running when the reader stops the reply says Interrupted, and is saved so", async () => {
  setChatTransport({
    async *sendTurn(_request, signal) {
      yield { type: "text", text: "Let me look that up." } satisfies ChatStreamChunk;
      yield {
        type: "tool",
        phase: "start",
        id: "web",
        tool: "web_search",
        detail: "Walden Pond depth",
        input: '{ "query": "Walden Pond depth" }',
      };
      yield { type: "tool", phase: "update", id: "web", output: "1 result so far" };
      // The search runs until the reader stops the reply.
      await new Promise<never>((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }),
      );
    },
  });
  app.native.answer("ai_chat_load", []).answer("ai_chat_commit", accept);
  await app.render(<BookChatPanel bookId="walden-2" bookTitle="Walden" />);
  await ask("How deep is the pond?");
  await app.screen.findByText("Let me look that up.");

  await app.user.click(await app.screen.findByRole("button", { name: "Stop generating" }));
  await app.user.click(await app.screen.findByRole("button", { name: "1 tool call · 1 interrupted" }));
  expect(
    await app.screen.findByRole("button", { name: "Searching the web · Walden Pond depth · Interrupted" }),
  ).toBeDefined();

  await eventually(() =>
    expect(savedTools()).toMatchObject([{ tool: "web_search", state: "interrupted", output: "1 result so far" }]),
  );
});

test("what the reader opens in a reply being written is still open once it is finished", async () => {
  let finish = () => {};
  const written = new Promise<void>((resolve) => {
    finish = resolve;
  });
  setChatTransport({
    async *sendTurn() {
      const call = { type: "tool", id: "notes", tool: "get_annotations" } as const;
      yield { ...call, phase: "start", input: "{}" } satisfies ChatStreamChunk;
      yield { ...call, phase: "end", outcome: "done", output: '{ "annotations": [] }' };
      yield { type: "text", text: "A long one it is." };
      await written;
    },
  });
  app.native.answer("ai_chat_load", []).answer("ai_chat_commit", accept);
  await app.render(<BookChatPanel bookId="walden-open" bookTitle="Walden" />);
  await ask("Pick my next book.");
  const steps = await app.screen.findByRole("button", { name: "1 tool call" });
  await app.user.click(steps);
  expect(steps.getAttribute("aria-expanded")).toBe("true");
  expect(app.screen.queryByRole("button", { name: "Regenerate response" })).toBeNull();

  finish();
  await app.screen.findByRole("button", { name: "Regenerate response" });
  // The same button, not one like it: the reply was not drawn anew.
  expect(app.screen.getByRole("button", { name: "1 tool call" }) === steps).toBe(true);
  expect(steps.getAttribute("aria-expanded")).toBe("true");
});

test("a saved reply with a call that never got its result reads as Interrupted, not done", async () => {
  const parts: ChatAssistantPart[] = [
    { type: "text", text: "Checking your highlights." },
    { type: "tool", id: "notes", tool: "get_annotations", state: "running" },
  ];
  app.native.answer("ai_chat_load", [
    {
      id: "u1",
      conversationId: "walden-3",
      role: "user",
      seq: 0,
      content: "What did I highlight?",
      createdAt: "2026-12-20T09:00:00.000Z",
    },
    {
      id: "a1",
      conversationId: "walden-3",
      role: "assistant",
      seq: 1,
      content: "Checking your highlights.",
      createdAt: "2026-12-20T09:00:01.000Z",
      partsJson: JSON.stringify(parts),
    },
  ]);
  await app.render(<BookChatPanel bookId="walden-3" bookTitle="Walden" />);

  await app.user.click(await app.screen.findByRole("button", { name: "1 tool call · 1 interrupted" }));
  // No trace to open: the row is plain text, read by its words.
  expect(await app.screen.findByText("Reading your highlights")).toBeDefined();
  expect(app.screen.getByText("· Interrupted", { exact: false })).toBeDefined();
});
