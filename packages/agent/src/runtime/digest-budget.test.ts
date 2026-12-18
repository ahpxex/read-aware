import { expect, test } from "bun:test";
import type { Id } from "@read-aware/core";
import { createInMemoryDeps } from "../testing/fixtures";
import { AUTOMATIC_DIGEST_BACKLOG_CHARS } from "../memory/digest-run";
import { CHAPTER_TEXT_BUDGET } from "../memory/chapter-digest";
import { createAgentRuntime } from "./runtime";

/** A finished book of `chapters` full-length chapters (each counts the per-chapter cut). */
function runtimeFor(chapters: number) {
  const { deps } = createInMemoryDeps({
    books: [{ id: "b", title: "Book", status: "finished", narrativity: "expository", spoilerSensitive: false }],
    chapters: {
      b: Array.from({ length: chapters }, (_, index) => ({
        title: `C${index}`,
        text: "x".repeat(CHAPTER_TEXT_BUDGET + 1),
        hrefs: [`c${index}`],
      })),
    },
  });
  let requests = 0;
  const runtime = createAgentRuntime({
    deps,
    account: { kind: "api-key", provider: "openai", apiKey: "test" },
    models: { smart: "test", fast: "test" },
    fetch: async () => {
      requests++;
      throw new Error("offline");
    },
  });
  return { runtime, requests: () => requests };
}

test("the warm-up and the idle tick leave a book alone when its backlog is past the automatic budget", async () => {
  const over = Math.floor(AUTOMATIC_DIGEST_BACKLOG_CHARS / CHAPTER_TEXT_BUDGET) + 1;
  const { runtime, requests } = runtimeFor(over);
  expect(await runtime.digestBookCatchUp("b" as Id, { concurrency: 6 })).toMatchObject({
    status: "partial",
    reason: "backlog-over-budget",
    attempted: 0,
    remaining: over,
  });
  expect(await runtime.digestBook("b" as Id, { maxChapters: 2 })).toMatchObject({
    reason: "backlog-over-budget",
    attempted: 0,
  });
  expect(requests()).toBe(0);
});

test("a backlog at the automatic budget still warms up", async () => {
  const { runtime, requests } = runtimeFor(Math.floor(AUTOMATIC_DIGEST_BACKLOG_CHARS / CHAPTER_TEXT_BUDGET));
  const report = await runtime.digestBook("b" as Id, { maxChapters: 1 });
  expect(report.reason).not.toBe("backlog-over-budget");
  expect(report.attempted).toBe(1);
  expect(requests()).toBeGreaterThan(0);
});
