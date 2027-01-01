import { expect, test } from "bun:test";
import { createInMemoryDeps } from "../testing/fixtures";
import type { ReaderToolContext } from "../ports";
import { buildAgentTools } from "./registry";

const ready = (): ReaderToolContext => ({
  bookId: "book",
  session: true,
  ready: true,
  modes: true,
  playback: true,
});
test("host discovery filters ambient failures, preserves recovery/queries and explains missing tools without leaking reader text", async () => {
  const { deps } = createInMemoryDeps();
  let context = ready();
  deps.reader.toolContext = () => context;
  const scope = { kind: "book", bookId: "book" } as const;
  const initial = buildAgentTools(scope, deps),
    stale = initial.find((tool) => tool.name === "control_read_aloud")!;
  context = { ...context, ready: false };
  let tools = buildAgentTools(scope, deps),
    names = tools.map((tool) => tool.name);
  expect(names).not.toContain("control_read_aloud");
  expect(names).toContain("navigate_reading");
  expect(names).toContain("get_reading_session");
  expect(names).toContain("open_book");
  const result = await tools
    .find((tool) => tool.name === "get_host_capabilities")!
    .execute("catalog", { catalog: "tools", includeUnavailable: true, query: "control_read_aloud" });
  expect(JSON.parse((result.content[0] as { text: string }).text).items).toMatchObject([
    {
      name: "control_read_aloud",
      registered: false,
      availability: { state: "unavailable", reason: "reader-not-ready" },
    },
  ]);
  await expect(stale.execute("stale", { action: "start" })).rejects.toMatchObject({ code: "ui/unavailable" });
  context = { ...ready(), bookId: "foreign" };
  tools = buildAgentTools(scope, deps);
  names = tools.map((tool) => tool.name);
  expect(names).not.toContain("navigate_reading");
  context = ready();
  expect(buildAgentTools(scope, deps).some((tool) => tool.name === "control_read_aloud")).toBe(true);
});

test("modes and read aloud gate independently; failed metadata does not block pure queries", () => {
  const { deps } = createInMemoryDeps();
  deps.reader.toolContext = () => ({ ...ready(), modes: false });
  const names = buildAgentTools({ kind: "global", threadId: "global" }, deps).map((tool) => tool.name);
  expect(names).not.toContain("configure_reading_mode");
  expect(names).toContain("control_read_aloud");
  expect(names).toContain("get_reading_session");
  expect(names).toContain("list_books");
  deps.reader.toolContext = () => {
    throw Error("PRIVATE_RUNTIME_ERROR");
  };
  const failed = buildAgentTools({ kind: "global", threadId: "global" }, deps);
  expect(failed.some((tool) => tool.name === "control_read_aloud")).toBe(false);
  expect(failed.some((tool) => tool.name === "list_books")).toBe(true);
});

test("the host path holds every tool to its schema, unknown keys included", async () => {
  const { deps } = createInMemoryDeps();
  deps.reader.toolContext = ready;
  const tools = buildAgentTools({ kind: "book", bookId: "book" }, deps);
  const tool = (name: string) => tools.find((item) => item.name === name)!;
  for (const [name, input] of [
    ["control_read_aloud", { action: "stop", force: true }],
    ["search_memory", { scopes: ["book:other"] }],
    ["get_host_capabilities", { bookId: "other" }],
  ] as const)
    await expect(tool(name).execute("extra", input)).rejects.toThrow("Validation failed");
});
