import { expect, test } from "bun:test";
import { AppError } from "@read-aware/core";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildAgentTools } from "./registry";

const SCOPES = [
  { kind: "global", threadId: "global" },
  { kind: "book", bookId: "book" },
] as const;

test("both agent scopes open a page through the shared workspace port, with cancellation and original failures", async () => {
  for (const scope of SCOPES) {
    const { deps } = createInMemoryDeps(),
      calls: unknown[] = [],
      error = new AppError("ui/superseded", "stale");
    deps.workspace.navigate = async (...args) => {
      calls.push(args);
      throw error;
    };
    const tool = buildAgentTools(scope, deps).find((t) => t.name === "navigate_app")!;
    const abort = new AbortController();
    expect(await tool.execute("test", { target: { surface: "stats" } }, abort.signal).catch((e) => e)).toBe(error);
    expect(calls).toEqual([[{ surface: "stats" }, abort.signal]]);
    abort.abort(error);
    await expect(tool.execute("test", { target: { surface: "stats" } }, abort.signal)).rejects.toBe(error);
    expect(calls.length).toBe(1);
  }
});

test("a page is opened, never worked: selecting books and the command search are not offered", async () => {
  const { deps } = createInMemoryDeps();
  const tool = buildAgentTools(SCOPES[0], deps).find((t) => t.name === "navigate_app")!;
  const answer = await tool.execute("go", { target: { surface: "settings", section: "dataSync" } });
  expect(JSON.parse((answer.content[0] as { text: string }).text)).toEqual({
    status: "completed",
    surface: "shelf",
    collectionId: null,
    settingsSection: "dataSync",
  });
  for (const target of [
    { surface: "search", query: "x" },
    { surface: "shelf", selection: { active: true, bookIds: ["b"] } },
  ])
    await expect(tool.execute("ui", { target })).rejects.toThrow("Validation failed");
});
