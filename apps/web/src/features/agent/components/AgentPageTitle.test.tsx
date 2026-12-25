/**
 * The open conversation's title in a phone's header and the list of the others
 * that drops from it, over the conversation domain; only the native store
 * answers (`ai_chat_list`, `commit_events`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { activeGlobalThreadAtom, newGlobalThreadId } from "@/features/ai";
import { claimBackRequest } from "@/platform/back-navigation";
import { PageTitleSlot } from "@/features/navigation/components/PageTitle";
import { AgentPageTitle } from "./AgentPageTitle";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  getDefaultStore().set(activeGlobalThreadAtom, newGlobalThreadId());
});
afterEach(() => app.cleanup());

const renderTitle = () =>
  app.render(
    <>
      <PageTitleSlot page="agent" />
      <AgentPageTitle />
    </>,
  );

test("an open conversation goes by its title, a new one by none", async () => {
  const id = getDefaultStore().get(activeGlobalThreadAtom);
  app.native.answer("ai_chat_list", [
    {
      id,
      title: "What Ivan believes",
      preview: "tell me about ivan",
      messageCount: 2,
      updatedAt: "2026-12-21T09:00:00Z",
    },
  ]);
  await renderTitle();
  const title = await app.screen.findByRole("heading", { level: 1 });
  expect(title.textContent).toBe("Agent, What Ivan believes");

  await act(async () => getDefaultStore().set(activeGlobalThreadAtom, newGlobalThreadId()));
  expect(title.textContent).toBe("Agent, New conversation");
});

test("a list the store cannot read leaves the page its own name, not a new conversation's", async () => {
  app.native.fail("ai_chat_list", "db/locked", "database is locked");
  await renderTitle();
  const title = await app.screen.findByRole("heading", { level: 1 });
  expect(title.textContent).toBe("Agent");
});

const conversation = (id: string, title: string) => ({
  id,
  title,
  preview: title,
  messageCount: 2,
  updatedAt: new Date().toISOString(),
});
const titleButton = () => app.within(app.screen.getByRole("heading", { level: 1 })).getByRole("button");
async function titled(text: string) {
  const title = await app.screen.findByRole("heading", { level: 1 });
  expect(title.textContent).toBe(text);
  return title;
}
const list = () => app.screen.queryByRole("dialog", { name: "Search conversations" });
const selected = () => app.screen.getAllByRole("option").map((option) => option.getAttribute("aria-selected"));

test("the title opens the other conversations, and one of them opens from there", async () => {
  getDefaultStore().set(activeGlobalThreadAtom, "thread-ivan");
  app.native.answer("ai_chat_list", [
    conversation("thread-ivan", "What Ivan believes"),
    conversation("thread-shelf", "Books by Martin Fowler"),
  ]);
  await renderTitle();
  await titled("Agent, What Ivan believes");

  await app.user.click(titleButton());
  expect(titleButton().getAttribute("aria-expanded")).toBe("true");
  // It opens on the choice, not on a keyboard over it.
  expect(app.document.activeElement?.getAttribute("role")).not.toBe("combobox");
  await app.user.click(app.screen.getByRole("option", { name: /Books by Martin Fowler/ }));

  expect(list()).toBeNull();
  expect(getDefaultStore().get(activeGlobalThreadAtom)).toBe("thread-shelf");
  expect(titleButton().textContent).toBe("Books by Martin Fowler");
});

test("a new conversation is none of those listed, so none is marked as open", async () => {
  app.native.answer("ai_chat_list", [conversation("thread-a", "Walden"), conversation("thread-b", "Dune")]);
  await renderTitle();
  await titled("Agent, New conversation");
  await app.user.click(titleButton());
  expect(selected()).toEqual(["false", "false"]);
  await app.user.keyboard("{ArrowDown}");
  expect(selected()).toEqual(["true", "false"]);
});

test("with no conversation yet the title opens nothing", async () => {
  app.native.answer("ai_chat_list", []);
  await renderTitle();
  const title = await titled("Agent, New conversation");
  expect(app.within(title).queryByRole("button")).toBeNull();
});

test("conversations that could not be read are said to be so where they would be listed, with a retry", async () => {
  app.native.fail("ai_chat_list", "db/locked", "database is locked");
  await renderTitle();
  await titled("Agent");
  await app.user.click(titleButton());
  expect(app.screen.getByRole("alert").textContent).toContain("ReadAware is busy with your library.");

  app.native.answer("ai_chat_list", [conversation("thread-a", "Walden")]);
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  expect(await app.screen.findByRole("option", { name: /Walden/ })).toBeDefined();
});

test("Android's back closes the list and not the page", async () => {
  app.native.answer("ai_chat_list", [conversation("thread-a", "Walden")]);
  await renderTitle();
  await app.screen.findByRole("heading", { level: 1 });
  await app.user.click(titleButton());
  expect(list()).not.toBeNull();
  const back = new app.window.Event("ra-back-request", { cancelable: true }) as unknown as Event;
  await act(async () => claimBackRequest(back));
  expect(back.defaultPrevented).toBe(true);
  expect(list()).toBeNull();
});
