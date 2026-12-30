import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { SAVED_QUESTION_PREFIX } from "@/platform/saved-question-key";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { canSaveQuestion, getSavedQuestions, SAVED_QUESTION_LIMITS } from "./saved-questions";

const KEY = `${SAVED_QUESTION_PREFIX}q`;
let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(async () => {
  await seedLocalKV({ [KEY]: null });
  await app.cleanup();
});
const labelOf = async (name: string | undefined, text: string) => {
  await seedLocalKV({ [KEY]: JSON.stringify({ name, text, createdAt: "2026-12-30T00:00:00.000Z" }) });
  return getSavedQuestions()[0]?.label;
};

test("a question is called by its name, or by how it begins", async () => {
  expect(await labelOf("Quiz me", "Ask me three questions.")).toBe("Quiz me");
  expect(await labelOf("  ", "Ask me  three questions.\nOne at a time.")).toBe("Ask me three questions.");
  expect(await labelOf(undefined, "为什么？")).toBe("为什么？");
  // Cut between letters as the reader sees them, never inside one.
  const family = "👨‍👩‍👧";
  const label = await labelOf("", family.repeat(50));
  expect(label).toBe(`${family.repeat(SAVED_QUESTION_LIMITS.name - 1)}…`);
});

test("a question needs words, within the limit", () => {
  expect(canSaveQuestion(" \n ")).toBe(false);
  expect(canSaveQuestion("Why?")).toBe(true);
  expect(canSaveQuestion("x".repeat(SAVED_QUESTION_LIMITS.text + 1))).toBe(false);
});
