/**
 * A plugin's shelf popup failing inside the dialog host, as the desktop app
 * runs it: the header action registry, `openHeaderActionDialog` (what the
 * overflow menu and the command palette call), the plugin store's dialog
 * request and the host's in-place error state. The action's `view` is what
 * the plugin's Worker would answer; nothing native is involved.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { getDefaultStore } from "jotai";
import { AppError } from "@read-aware/core";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { openHeaderActionDialog } from "../lib/open-header-action";
import { contributionKey, type PluginView, type RegisteredHeaderAction } from "../lib/plugin-types";
import { headerActionsAtom, registerHeaderActionContribution } from "../state/contributions";
import { pluginDialogAtom } from "../state/plugin-dialog";
import { PluginDialogHost } from "./PluginDialogHost";

let app: AppDom;
let registration: { dispose(): void } | undefined;
beforeEach(async () => {
  app = await installAppDom();
  getDefaultStore().set(pluginDialogAtom, null);
});
afterEach(async () => {
  registration?.dispose();
  registration = undefined;
  getDefaultStore().set(pluginDialogAtom, null);
  await app.cleanup();
});

/** Highlights' shelf popup, whose view answers with `answers` in turn. */
function highlights(...answers: Array<() => Promise<PluginView>>): RegisteredHeaderAction {
  let call = 0;
  registration = registerHeaderActionContribution({
    key: contributionKey("highlights", "recent"),
    pluginId: "highlights",
    pluginName: "Highlights",
    id: "recent",
    title: "Recent highlights",
    surface: "shelf",
    view: () => answers[Math.min(call++, answers.length - 1)]!(),
  });
  return getDefaultStore()
    .get(headerActionsAtom)
    .find((action) => action.pluginId === "highlights")!;
}

async function open(action: RegisteredHeaderAction) {
  await app.render(<PluginDialogHost />);
  await act(async () => {
    await openHeaderActionDialog(action, {});
  });
}

test("a popup that failed for a reason retrying cannot fix offers the fix, not a retry", async () => {
  const action = highlights(() => Promise.reject(new AppError("ai/not-configured", "no provider key")));
  await open(action);

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("AI isn’t set up yet");
  expect(alert.textContent).not.toContain("no provider key");
  expect(app.screen.getByRole("button", { name: "Open settings" })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a popup that failed for a passing reason offers a retry, which opens it", async () => {
  const action = highlights(
    () => Promise.reject(new AppError("ai/network", "fetch failed")),
    async () => ({ kind: "markdown", markdown: "Three new highlights" }),
  );
  await open(action);

  await app.screen.findByText("Couldn’t reach the AI provider. Check your connection and try again.");
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));

  expect(await app.screen.findByText("Three new highlights")).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("on a phone a popup is a sheet without a footer, gone once it is out of view", async () => {
  await app.cleanup();
  app = await installAppDom({ width: 390, height: 844 });
  await open(
    highlights(async () => ({
      kind: "detail",
      content: [{ kind: "text", text: "Three new highlights" }],
      actions: [{ id: "copy", label: "Copy all", run: () => undefined }],
    })),
  );
  const sheet = await app.screen.findByRole("dialog");
  const text = await app.within(sheet).findByText("Three new highlights");
  const action = app.within(sheet).getByRole("button", { name: "Copy all" });
  expect(text.compareDocumentPosition(action) & 4).toBe(4); // After the text.
  expect(app.within(sheet).queryByRole("button", { name: "Close" })).toBeNull();

  await app.user.keyboard("{Escape}");
  // Whole while it leaves, then let go.
  expect(getDefaultStore().get(pluginDialogAtom)).not.toBeNull();
  await eventually(() => expect(getDefaultStore().get(pluginDialogAtom)).toBeNull());
  expect(app.screen.queryByText("Three new highlights")).toBeNull();
});
