import { expect, test } from "bun:test";
import { validateToolArguments, type JsonObject } from "@earendil-works/pi-ai";
import type { RuntimeDeps } from "../ports";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildChangeTools } from "./change-tools";

const cursor = "0123456789abcdef".repeat(3);
const query = { areas: ["reading"], bookId: "walden" };
type Port = ReturnType<NonNullable<RuntimeDeps["changes"]>>;

/** The change tools over a port that records what reached it, called the way the runtime calls them: checked first. */
function changeTools() {
  const calls: unknown[][] = [];
  const answer = (name: string) =>
    (async (...args: unknown[]) => {
      calls.push([name, ...args.slice(0, -1)]);
      return { cursor, items: [], hasMore: false };
    }) as never;
  const port: Port = { open: answer("open"), read: answer("read") };
  const deps: RuntimeDeps = { ...createInMemoryDeps().deps, changes: () => port };
  const tools = buildChangeTools({ kind: "global", threadId: "thread" }, deps);
  const call = async (name: string, args: JsonObject) => {
    const tool = tools.find((candidate) => candidate.name === name)!;
    const checked = validateToolArguments(tool, { type: "toolCall", id: "call", name, arguments: args });
    return tool.execute("call", checked as never);
  };
  return { calls, call };
}

test("a change cursor is opened and read with the same query, and a page asks for one to a hundred notices", async () => {
  const { calls, call } = changeTools();
  await call("open_change_cursor", { query });
  await call("read_changes", { query, cursor });
  await call("read_changes", { query, cursor, limit: 1 });
  await call("read_changes", { query, cursor, limit: 100 });
  expect(calls).toEqual([
    ["open", query],
    ["read", query, cursor, undefined],
    ["read", query, cursor, 1],
    ["read", query, cursor, 100],
  ]);
});

test("a request outside the bounds never reaches the change log", async () => {
  const { calls, call } = changeTools();
  const refused: JsonObject[] = [
    { query, cursor, limit: 0 },
    { query, cursor, limit: 101 },
    { query, cursor: cursor.slice(1) },
    { query, cursor: `${cursor}0` },
    { query: { areas: [] }, cursor },
    { query: { areas: ["everything"] }, cursor },
    { query: { areas: ["reading"], bookId: "" }, cursor },
  ];
  for (const args of refused) await expect(call("read_changes", args)).rejects.toThrow();
  expect(calls).toEqual([]);
});

test("without a change log there are no change tools", () => {
  const { deps } = createInMemoryDeps();
  expect(buildChangeTools({ kind: "global", threadId: "thread" }, { ...deps, changes: undefined })).toEqual([]);
});
