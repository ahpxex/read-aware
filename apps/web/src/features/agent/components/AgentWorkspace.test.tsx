/**
 * The Agent page's conversation as the desktop app runs it: the workspace,
 * transcript and composer, `useBookConversation`, the live-turn store, the
 * conversation store's event diff and its commit, with only the native store
 * answered (`ai_chat_load`, `ai_chat_commit`, `commit_events`) and the model
 * standing in at the chat transport seam (`setChatTransport`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { activeGlobalThreadAtom } from "@/features/ai";
import { getChatTransport, setChatTransport } from "@/features/ai/lib/chat-transport";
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
