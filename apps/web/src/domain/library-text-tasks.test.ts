import { afterEach, expect, spyOn, test } from "bun:test";
import type { BookTextTaskSnapshot } from "@read-aware/core";
import { BookTextTaskOwner } from "../features/library/lib/book-text-tasks";
import { createBookTextPort } from "../features/ai/agent/ports/book-text-port";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
const own = <T extends { mockRestore(): void }>(spy: T): T => {
  cleanups.push(() => spy.mockRestore());
  return spy;
};
const task: BookTextTaskSnapshot = {
  bookId: "book",
  taskId: "task",
  mode: "prepare",
  priority: "normal",
  timeoutMs: 1800000,
  deadlineAt: "2026-09-12T12:30:00Z",
  waitReason: null,
  status: "paused",
  revision: 2,
  createdAt: "now",
  updatedAt: "now",
  textState: {
    bookId: "book",
    contentVersion: "v",
    status: "preparing",
    text: "unknown",
    chapterCount: 0,
    progress: null,
  },
};

test("the Agent pauses, resumes and orders the preparation of a book's text as itself", async () => {
  const priority = own(
    spyOn(BookTextTaskOwner.prototype, "setPriority").mockReturnValue({ ...task, priority: "background" }),
  );
  const pause = own(spyOn(BookTextTaskOwner.prototype, "pause").mockReturnValue(task));
  const resume = own(
    spyOn(BookTextTaskOwner.prototype, "resume").mockReturnValue({ ...task, status: "running", revision: 3 }),
  );
  const agent = createBookTextPort().preparation!;
  expect(await agent.setPriority("book", "task", "background")).toMatchObject({ priority: "background" });
  expect(await agent.pause("book", "task")).toEqual(task);
  expect(await agent.resume("book", "task")).toMatchObject({ status: "running", revision: 3 });
  expect(priority.mock.calls).toEqual([["book", "task", "background", "agent"]]);
  expect(pause.mock.calls).toEqual([["book", "task", "agent"]]);
  expect(resume.mock.calls).toEqual([["book", "task", "agent"]]);
});
