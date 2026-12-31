/**
 * The Agent page as the reader arrives on it: a composer ready to type in, a
 * mix of ways in that belongs to the conversation, and the header's own
 * actions, inline and folded into the dots menu.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { connectAI, disconnectAI } from "@tests/helpers/ai-connection";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { activeGlobalThreadAtom } from "@/features/ai";
import { composerDraftsAtom } from "@/features/ai/state/composer-drafts";
import { MenuOverflow } from "@/features/menus/components/MenuOverflow";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";
import { useAgentHeaderActions } from "../hooks/useAgentHeaderActions";
import { threadsPaletteOpenAtom } from "../state/threads-palette";
import { AgentWorkspace } from "./AgentWorkspace";
import { ThreadsPalette } from "./ThreadsPalette";

const store = getDefaultStore();
let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  app.window.HTMLElement.prototype.scrollTo = () => {};
  store.set(composerDraftsAtom, new Map());
  store.set(threadsPaletteOpenAtom, false);
  app.native.answer("ai_chat_marks", []);
  app.native.answer("ai_chat_load", []).answer("ai_chat_list", []);
  await connectAI(app);
});
afterEach(async () => {
  await disconnectAI();
  await app.cleanup();
});

const composer = () => app.screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const focused = () => app.document.activeElement === composer();
const switchTo = (threadId: string) => act(async () => store.set(activeGlobalThreadAtom, threadId));
const waysIn = async () => (await app.screen.findAllByRole("listitem")).map((item) => item.textContent);

test("the composer has the caret on arrival and after moving to another conversation", async () => {
  store.set(activeGlobalThreadAtom, "thread-arrival-1");
  await app.render(<AgentWorkspace />);
  await eventually(() => expect(focused()).toBe(true));
  await act(async () => composer().blur());
  await switchTo("thread-arrival-2");
  await eventually(() => expect(focused()).toBe(true));
});

test("a new conversation offers four ways in, the same ones while it stays open and others for the next", async () => {
  store.set(activeGlobalThreadAtom, "thread-arrival-3");
  await app.render(<AgentWorkspace />);
  const first = await waysIn();
  expect(first).toHaveLength(4);
  await app.user.type(composer(), "x");
  await app.user.clear(composer());
  expect(await waysIn()).toEqual(first);

  // A mix is drawn at random, so one move may land on the same four: a dozen do not.
  const seen = new Set([first.join()]);
  for (let index = 0; index < 12; index++) {
    await switchTo(`thread-arrival-mix-${index}`);
    const ways = await waysIn();
    expect(ways).toHaveLength(4);
    seen.add(ways.join());
  }
  expect(seen.size).toBeGreaterThan(1);
});

test("a way in fills the composer to be edited, sends nothing, and leaves what the reader has typed alone", async () => {
  store.set(activeGlobalThreadAtom, "thread-arrival-4");
  await app.render(<AgentWorkspace />);
  const [first, second] = await waysIn();
  await app.user.click(app.screen.getByRole("button", { name: first! }));
  expect(composer().value).toBe(first!);
  expect(focused()).toBe(true);
  await app.user.click(app.screen.getByRole("button", { name: second! }));
  expect(composer().value).toBe(first!);
  expect(app.native.callsTo("ai_chat_commit")).toEqual([]);
});

test("before AI is set up the page says so and leads to its settings, and offers its ways in once it is", async () => {
  await disconnectAI();
  store.set(settingsOpenAtom, false);
  store.set(activeGlobalThreadAtom, "thread-arrival-5");
  await app.render(<AgentWorkspace />);

  expect(await app.screen.findByRole("heading", { name: "AI isn’t set up yet" })).toBeDefined();
  expect(app.screen.queryByRole("listitem")).toBeNull();
  await app.user.click(app.screen.getByRole("button", { name: "Open settings" }));
  expect(store.get(settingsOpenAtom)).toBe(true);
  expect(store.get(settingsSectionRequestAtom)).toBe("ai");

  // Set up in the settings over it, the page follows without being reopened.
  await act(() => connectAI(app));
  expect(await waysIn()).toHaveLength(4);
  expect(app.screen.queryByRole("heading", { name: "AI isn’t set up yet" })).toBeNull();
  store.set(settingsOpenAtom, false);
  store.set(settingsSectionRequestAtom, null);
});

function Header({ onNew }: { onNew: () => void }) {
  const actions = useAgentHeaderActions({ onNewConversation: onNew });
  return (
    <>
      <nav aria-label="Inline">
        {actions.map((action) => (
          <span key={action.id}>{action.inline}</span>
        ))}
      </nav>
      <nav aria-label="Folded">
        <MenuOverflow entries={actions.map((action) => action.overflow)} />
      </nav>
      <ThreadsPalette />
    </>
  );
}

test("New conversation and Conversations work the same inline and from the dots menu", async () => {
  let started = 0;
  await app.render(<Header onNew={() => started++} />);
  const inline = app.within(app.screen.getByRole("navigation", { name: "Inline" }));
  const palette = () => app.screen.queryByRole("dialog", { name: "Search conversations" });

  await app.user.click(inline.getByRole("button", { name: "New conversation" }));
  expect(started).toBe(1);
  await app.user.click(inline.getByRole("button", { name: "Conversations" }));
  expect(palette()).not.toBeNull();
  await app.user.keyboard("{Escape}");
  expect(palette()).toBeNull();

  const folded = app.within(app.screen.getByRole("navigation", { name: "Folded" }));
  await app.user.click(folded.getByRole("button"));
  await app.user.click(await folded.findByRole("button", { name: "New conversation" }));
  expect(started).toBe(2);
  await app.user.click(folded.getByRole("button"));
  await app.user.click(await folded.findByRole("button", { name: "Conversations" }));
  expect(palette()).not.toBeNull();
});
