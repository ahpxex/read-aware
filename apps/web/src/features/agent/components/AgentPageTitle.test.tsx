/**
 * The open conversation's title in a phone's header, over the conversation
 * domain's list; only the native store answers (`ai_chat_list`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { activeGlobalThreadAtom, newGlobalThreadId } from "@/features/ai";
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
