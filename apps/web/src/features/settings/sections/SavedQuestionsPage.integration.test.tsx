/**
 * Settings → AI → Saved questions over the real store: only the native side is
 * answered (`set_kv`, `delete_kv`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { LocalWriteFailureToasts } from "@/components/LocalWriteFailureToasts";
import { getSavedQuestions } from "@/domain/saved-questions";
import { SAVED_QUESTION_PREFIX } from "@/platform/saved-question-key";
import { SettingsStandIn } from "@/story-support/settings-page";
import { AIPanel } from "./AIPanel";

const SIGNED_OUT = {
  syncEnabled: false,
  remoteAccountId: null,
  encryptionKeyRef: null,
  lastPushAt: null,
  lastPullAt: null,
};
const stored = (name: string, text: string, createdAt: string) => JSON.stringify({ name, text, createdAt });

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("sync_profile_get", SIGNED_OUT);
  for (const command of ["set_kv", "set_kv_batch", "delete_kv"]) app.native.answer(command, null);
});
afterEach(async () => {
  await act(() =>
    seedLocalKV(Object.fromEntries(getSavedQuestions().map((question) => [SAVED_QUESTION_PREFIX + question.id, null]))),
  );
  await app.cleanup();
});

const renderPage = () =>
  app.render(
    <>
      <LocalWriteFailureToasts />
      <SettingsStandIn at="ai/questions">
        <AIPanel />
      </SettingsStandIn>
    </>,
  );
const field = (name: string) => app.screen.getByRole<HTMLInputElement>("textbox", { name });

test("a starter opens as a new question, and saving it puts it in the list", async () => {
  await renderPage();
  await app.user.click(app.screen.getByRole("button", { name: /Quiz me/ }));
  expect(field("Name").value).toBe("Quiz me");
  await app.user.clear(field("Name"));
  await app.user.type(field("Name"), "Test me");
  await app.user.click(app.screen.getByRole("button", { name: "Save" }));

  expect(await app.screen.findByRole("button", { name: /Test me/ })).toBeDefined();
  expect(app.screen.queryByRole("button", { name: /In plain words/ })).toBeNull();
  expect(getSavedQuestions()).toMatchObject([{ name: "Test me", text: expect.stringContaining("three questions") }]);
});

test("a question needs words, and no name", async () => {
  await renderPage();
  await app.user.click(app.screen.getByRole("button", { name: "Add a question" }));
  expect(app.document.activeElement).toBe(field("Question"));
  expect(app.screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
  await app.user.type(field("Question"), "Who wrote this?");
  await app.user.click(app.screen.getByRole("button", { name: "Save" }));
  expect(await app.screen.findByRole("button", { name: /Who wrote this\?$/ })).toBeDefined();
  expect(getSavedQuestions()).toMatchObject([{ name: "", label: "Who wrote this?", text: "Who wrote this?" }]);
});

test("closing a question without saving leaves it as it was and gives its row the focus back", async () => {
  await seedLocalKV({ [`${SAVED_QUESTION_PREFIX}a`]: stored("First", "One?", "2026-12-01T00:00:00.000Z") });
  await renderPage();
  await app.user.click(app.screen.getByRole("button", { name: /First/ }));
  await app.user.type(field("Question"), " And why?");
  await app.user.click(app.screen.getByRole("button", { name: "Cancel" }));
  expect(app.document.activeElement).toBe(app.screen.getByRole("button", { name: /First/ }));
  expect(getSavedQuestions()).toMatchObject([{ text: "One?" }]);
});

test("a question is edited in place and keeps its position; deleting asks first", async () => {
  await seedLocalKV({
    [`${SAVED_QUESTION_PREFIX}a`]: stored("First", "One?", "2026-12-01T00:00:00.000Z"),
    [`${SAVED_QUESTION_PREFIX}b`]: stored("Second", "Two?", "2026-12-02T00:00:00.000Z"),
  });
  await renderPage();
  await app.user.click(app.screen.getByRole("button", { name: /First/ }));
  await app.user.type(field("Question"), " And why?");
  await app.user.click(app.screen.getByRole("button", { name: "Save" }));
  await app.screen.findByText("One? And why?");
  expect(getSavedQuestions().map((question) => question.id)).toEqual(["a", "b"]);

  await app.user.click(app.screen.getByRole("button", { name: /Second/ }));
  await app.user.click(app.screen.getByRole("button", { name: "Delete" }));
  expect(app.document.activeElement).toBe(app.screen.getByRole("button", { name: "Cancel" }));
  expect(getSavedQuestions()).toHaveLength(2);
  await app.user.click(app.screen.getByRole("button", { name: "Delete" }));
  await act(async () => {});
  expect(getSavedQuestions().map((question) => question.id)).toEqual(["a"]);
});

test("a question the store refuses to keep is still in its form, and the reader is told", async () => {
  await renderPage();
  app.native.fail("set_kv", "db/locked", "database is locked");
  app.native.fail("set_kv_batch", "db/locked", "database is locked");
  await app.user.click(app.screen.getByRole("button", { name: /Quiz me/ }));
  await app.user.click(app.screen.getByRole("button", { name: "Save" }));

  expect((await app.screen.findByRole("status")).textContent).toContain("ReadAware is busy with your library.");
  expect(field("Name").value).toBe("Quiz me");
  expect(getSavedQuestions()).toEqual([]);
});

test("a question that arrives from another device shows in the open page; an unreadable one does not", async () => {
  await renderPage();
  await act(() =>
    seedLocalKV({
      [`${SAVED_QUESTION_PREFIX}far`]: stored("From the phone", "What now?", "2026-12-03T00:00:00.000Z"),
      [`${SAVED_QUESTION_PREFIX}bad`]: "{",
    }),
  );
  expect(app.screen.getByRole("button", { name: /From the phone/ })).toBeDefined();
  expect(getSavedQuestions()).toHaveLength(1);
  await seedLocalKV({ [`${SAVED_QUESTION_PREFIX}bad`]: null });
});
