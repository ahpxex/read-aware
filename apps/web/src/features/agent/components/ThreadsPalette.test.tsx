/**
 * The Agent page's thread palette as the desktop app runs it: the palette,
 * `useAgentThreads`, the conversations domain and its event commit, with only
 * the native store answered (`ai_chat_list`, `commit_events`, `ai_chat_restore`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { wait } from "@read-aware/ui/testing";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { activeGlobalThreadAtom } from "@/features/ai";
import { composerDraftsAtom, updateComposerDraftAtom } from "@/features/ai/state/composer-drafts";
import { composerDraftKey } from "@/features/ai/lib/composer-draft";
import { threadsPaletteOpenAtom } from "../state/threads-palette";
import { ThreadsPalette } from "./ThreadsPalette";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // What a deleted thread held, which undoing the delete puts back.
  app.native.answer("ai_chat_load", []).answer("ai_chat_marks", []);
});
afterEach(() => app.cleanup());

const today = new Date().toISOString();
const summary = (id: string, title: string) => ({ id, title, preview: title, updatedAt: today, messageCount: 2 });

async function openPalette(threads: ReturnType<typeof summary>[]) {
  let stored = threads;
  app.native.answer("ai_chat_list", () => stored);
  const store = getDefaultStore();
  store.set(activeGlobalThreadAtom, threads[0]!.id);
  store.set(threadsPaletteOpenAtom, true);
  await app.render(<ThreadsPalette />);
  return {
    /** What the store lists from now on. */
    list(next: ReturnType<typeof summary>[]) {
      stored = next;
    },
  };
}

test("Shift+Delete deletes the highlighted thread through the event log, and the list drops it", async () => {
  const shelf = summary("thread-shelf", "Books by Martin Fowler");
  const novels = summary("thread-novels", "Sort the novels by genre");
  const palette = await openPalette([shelf, novels]);
  const search = await app.screen.findByRole("combobox", { name: "Search conversations" });
  expect(await app.screen.findByRole("option", { name: /Books by Martin Fowler/ })).toBeDefined();

  app.native.answer("commit_events", () => {
    palette.list([shelf]);
    return { appended: 1, applied: 1 };
  });
  await app.user.click(search);
  await app.user.keyboard("{ArrowDown}");
  expect(app.screen.getByRole("option", { name: /Sort the novels/ }).getAttribute("aria-selected")).toBe("true");
  await app.user.keyboard("{Shift>}{Delete}{/Shift}");

  await eventually(() => expect(app.native.callsTo("commit_events")).toHaveLength(1));
  const commits = app.native.callsTo("commit_events") as Array<{ events: Array<{ type: string; payload: unknown }> }>;
  expect(commits.flatMap((commit) => commit.events.map((event) => [event.type, event.payload]))).toEqual([
    ["aiConversation.cleared", { conversationId: "thread-novels" }],
  ]);
  // The committed change re-reads the list: the deleted thread is gone and the palette stays open.
  await app.screen.findByText("1 result");
  expect(app.screen.queryByRole("option", { name: /Sort the novels/ })).toBeNull();
  expect(app.screen.getByRole("combobox", { name: "Search conversations" })).toBeDefined();
});

test("a delete the store refuses keeps the thread and says why", async () => {
  const shelf = summary("thread-shelf", "Books by Martin Fowler");
  await openPalette([shelf]);
  await app.screen.findByRole("option", { name: /Books by Martin Fowler/ });
  app.native.fail("commit_events", "db/locked", "database is locked");

  await app.user.keyboard("{Shift>}{Delete}{/Shift}");

  // Told in the app's words, not the store's.
  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn’t delete the conversation");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expect(app.screen.getByRole("option", { name: /Books by Martin Fowler/ })).toBeDefined();
});

test("a list the store cannot read is an error with a retry, never an empty list", async () => {
  app.native.fail("ai_chat_list", "db/locked", "database is locked");
  getDefaultStore().set(threadsPaletteOpenAtom, true);
  await app.render(<ThreadsPalette />);

  const retry = await app.screen.findByRole("button", { name: "Try again" });
  expect(app.screen.queryByText("No conversations yet.")).toBeNull();

  app.native.answer("ai_chat_list", [summary("thread-shelf", "Books by Martin Fowler")]);
  await app.user.click(retry);
  expect(await app.screen.findByRole("option", { name: /Books by Martin Fowler/ })).toBeDefined();
});

test("a delete that lands after the reader opened another thread leaves them on the thread they chose", async () => {
  const shelf = summary("thread-shelf", "Books by Martin Fowler");
  const novels = summary("thread-novels", "Sort the novels by genre");
  const poems = summary("thread-poems", "Poems about the sea");
  await openPalette([shelf, novels, poems]);
  const search = await app.screen.findByRole("combobox", { name: "Search conversations" });
  await app.screen.findByRole("option", { name: /Books by Martin Fowler/ });
  let land: (() => void) | undefined;
  app.native.answer(
    "commit_events",
    () => new Promise((resolve) => (land = () => resolve({ appended: 1, applied: 1 }))),
  );

  // Delete the open thread, and before the store has taken it, open another.
  await app.user.click(search);
  await app.user.keyboard("{Shift>}{Delete}{/Shift}");
  await app.user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  expect(getDefaultStore().get(activeGlobalThreadAtom)).toBe("thread-poems");
  await eventually(() => expect(land).toBeDefined());
  await act(async () => land!());

  expect(getDefaultStore().get(activeGlobalThreadAtom)).toBe("thread-poems");
});

test("opening the palette reads the threads once", async () => {
  await openPalette([summary("thread-shelf", "Books by Martin Fowler")]);
  await app.screen.findByRole("option", { name: /Books by Martin Fowler/ });
  await wait(0);

  expect(app.native.callsTo("ai_chat_list")).toHaveLength(1);
});

test("a deleted thread comes back with Undo: its messages, its draft, and on screen as it was", async () => {
  const shelf = summary("thread-shelf", "Books by Martin Fowler");
  const novels = summary("thread-novels", "Sort the novels by genre");
  const palette = await openPalette([shelf, novels]);
  const store = getDefaultStore();
  const target = { kind: "global", id: "thread-shelf" } as const;
  store.set(updateComposerDraftAtom, target, (draft) => ({ ...draft, text: "And his essays?" }));
  app.native.answer("ai_chat_load", [
    { id: "q1", conversationId: "thread-shelf", role: "user", seq: 0, content: "Which books?", createdAt: today },
  ]);
  app.native.answer("commit_events", () => {
    palette.list([novels]);
    app.native.answer("ai_chat_load", []);
    return { appended: 1, applied: 1 };
  });
  app.native.answer("ai_chat_restore", () => {
    palette.list([shelf, novels]);
    return { appended: 3, applied: 3 };
  });
  await app.screen.findByRole("option", { name: /Books by Martin Fowler/ });
  await app.user.keyboard("{Shift>}{Delete}{/Shift}");

  const notice = await app.screen.findByRole("status");
  expect(notice.textContent).toContain("Conversation deleted");
  expect(notice.textContent).toContain("Books by Martin Fowler");
  expect(store.get(activeGlobalThreadAtom)).toBe("thread-novels");
  expect(store.get(composerDraftsAtom).has(composerDraftKey(target))).toBe(false);

  await app.user.click(app.within(notice).getByRole("button", { name: "Undo" }));
  expect(await app.screen.findByRole("option", { name: /Books by Martin Fowler/ })).toBeDefined();
  await eventually(() => expect(store.get(activeGlobalThreadAtom)).toBe("thread-shelf"));
  expect(store.get(composerDraftsAtom).get(composerDraftKey(target))?.text).toBe("And his essays?");
  const [restored] = app.native.callsTo("ai_chat_restore") as Array<{ events: Array<{ type: string }> }>;
  expect(restored!.events.map((event) => event.type)).toEqual([
    "aiConversation.started",
    "aiMessage.appended",
    "aiConversation.titled",
  ]);
  store.set(composerDraftsAtom, new Map());
});
