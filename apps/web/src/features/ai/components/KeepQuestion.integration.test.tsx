/**
 * "Keep for later" under a question just asked, over the real store: only the
 * native side is answered.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { LocalWriteFailureToasts } from "@/components/LocalWriteFailureToasts";
import { getSavedQuestions } from "@/domain/saved-questions";
import { SAVED_QUESTION_PREFIX } from "@/platform/saved-question-key";
import { readingAiPrompt } from "../lib/reading-ai-prompts";
import { KeepQuestion } from "./KeepQuestion";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  for (const command of ["set_kv", "set_kv_batch", "delete_kv"]) app.native.answer(command, null);
});
afterEach(async () => {
  await act(() =>
    seedLocalKV(Object.fromEntries(getSavedQuestions().map((question) => [SAVED_QUESTION_PREFIX + question.id, null]))),
  );
  await app.cleanup();
});

const button = (name: string) => app.screen.getByRole("button", { name });
const offer = () => app.screen.queryByRole("button", { name: "Keep for later" });

test("a question is kept at one press, then named, or taken back", async () => {
  await app.render(<KeepQuestion text=" What would he say today? " />);
  await app.user.click(offer()!);
  expect((await app.screen.findByRole("status")).textContent).toBe("Kept in saved questions");
  expect(getSavedQuestions()).toMatchObject([{ name: "", text: "What would he say today?" }]);

  await app.user.click(button("Rename"));
  const name = app.screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
  expect(name.placeholder).toBe("What would he say today?");
  await app.user.type(name, "Today{Escape}");
  expect(getSavedQuestions()[0]!.name).toBe("");
  await app.user.click(button("Rename"));
  await app.user.type(app.screen.getByRole("textbox", { name: "Name" }), "Today{Enter}");
  await app.screen.findByRole("status");
  expect(getSavedQuestions()).toMatchObject([{ name: "Today", text: "What would he say today?" }]);

  await app.user.click(button("Undo"));
  expect(getSavedQuestions()).toEqual([]);
  expect(offer()).not.toBeNull();
});

test("a question already kept, or asked by one of the app's own actions, is not offered", async () => {
  await seedLocalKV({
    [`${SAVED_QUESTION_PREFIX}a`]: JSON.stringify({ name: "", text: "Why?", createdAt: "2026-12-01T00:00:00.000Z" }),
  });
  await app.render(<KeepQuestion text="Why?" />);
  expect(offer()).toBeNull();
  await app.render(<KeepQuestion text={readingAiPrompt("en", "summarizeChapter", 12)} />);
  expect(offer()).toBeNull();
  await app.render(<KeepQuestion text="Why not?" />);
  expect(offer()).not.toBeNull();
});

test("a question the store refuses is still offered, and the reader is told", async () => {
  await app.render(
    <>
      <LocalWriteFailureToasts />
      <KeepQuestion text="Why not?" />
    </>,
  );
  app.native.fail("set_kv", "db/locked", "database is locked");
  app.native.fail("set_kv_batch", "db/locked", "database is locked");
  await app.user.click(offer()!);
  expect((await app.screen.findByRole("status")).textContent).toContain("ReadAware is busy with your library.");
  expect(offer()).not.toBeNull();
  expect(getSavedQuestions()).toEqual([]);
});
