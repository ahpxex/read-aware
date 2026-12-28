/**
 * The Data & Sync page's context bundle group as the desktop app runs it: the
 * group, `useContextBundles`, the library and conversation reads and the
 * memory domain's history query, with only the native store answered
 * (`library_load`, `ai_chat_list`, `context_bundle_history`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import type { ContextBundleHistoryQuery } from "@read-aware/core";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { emitAppEvent } from "@/platform/app-events";
import { ContextBundlesGroup } from "./ContextBundlesGroup";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

const now = "2026-12-01T10:00:00.000Z";
const book = libraryBookRow("b1", { title: "The Locked Room", author: "Paul Auster" });
const thread = { id: "t1", title: "Plans", preview: "Plans", updatedAt: now, messageCount: 2 };

/** An empty history for whatever selector the group asks about. */
function emptyHistory() {
  app.native.answer("context_bundle_history", ({ query }: { query: ContextBundleHistoryQuery }) => ({
    selector: { kind: query.kind, scope: query.scope },
    items: [],
    offset: 0,
    nextOffset: null,
    total: 0,
    revision: `cbhist1:${"0".repeat(64)}`,
  }));
}

async function chooseRecipe(name: string) {
  await app.user.click(await app.screen.findByRole("combobox", { name: "What to save" }));
  await app.user.click(await app.screen.findByRole("option", { name }));
}

test("a library the store cannot list is an error with a retry, never “import a book first”", async () => {
  app.native.fail("library_load", "db/locked", "database is locked");
  app.native.answer("ai_chat_list", [thread]);
  emptyHistory();
  await app.render(<ContextBundlesGroup />);
  // The reader's own recipe needs no list: it still works.
  await app.screen.findByText("No versions yet.");

  await chooseRecipe("Book memory");

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(alert.textContent).not.toContain("database is locked");
  expect(app.screen.queryByText("Import a book or start a conversation first.")).toBeNull();

  app.native.answer("library_load", [book]);
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  expect(await app.screen.findByRole("combobox", { name: "About" })).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("a library that is really empty says to import a book", async () => {
  app.native.answer("library_load", []);
  app.native.answer("ai_chat_list", []);
  emptyHistory();
  await app.render(<ContextBundlesGroup />);
  await app.screen.findByText("No versions yet.");

  await chooseRecipe("Book memory");

  expect(await app.screen.findByText("Import a book or start a conversation first.")).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("versions asked for while synced changes are being applied show once they are, without a retry", async () => {
  app.native.answer("library_load", [book]);
  app.native.answer("ai_chat_list", []);
  app.native.fail("context_bundle_history", "memory/conflict", "Context history is awaiting projection replay");
  await app.render(<ContextBundlesGroup />);
  await app.screen.findByRole("alert");

  emptyHistory();
  await act(async () => emitAppEvent("projections-invalidated", { source: "remote" }));
  await app.screen.findByText("No versions yet.");
  expect(app.screen.queryByRole("alert")).toBeNull();
});
