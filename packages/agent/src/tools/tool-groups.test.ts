import { describe, expect, test } from "bun:test";
import type { Id } from "@read-aware/core";
import { createInMemoryDeps } from "../testing/fixtures";
import type { ThreadScope } from "../thread-scope";
import { buildAgentTools, buildModelTools, createAgentTurnState, preloadForMessage } from "./registry";
import { MAX_GROUPS_PER_CALL, TOOL_GROUP_NAMES, TOOL_GROUPS, type ToolGroupName } from "./tool-groups";

const scopes: ThreadScope[] = [
  { kind: "book", bookId: "b" as Id },
  { kind: "global", threadId: "groups" },
];

/** Registered only where a plugin offers a service; the fixture has none. */
const PLUGIN_SERVICE_TOOLS: readonly string[] = ["list_plugin_services", "call_plugin_service"];

function conversation(scope: ThreadScope) {
  const { deps } = createInMemoryDeps();
  const state = createAgentTurnState();
  const model = () => buildModelTools(scope, deps, state);
  const names = () => model().map((tool) => tool.name);
  const discovery = () => model().find((tool) => tool.name === "get_host_capabilities")!;
  const get = async (...groups: ToolGroupName[]) => {
    const result = await discovery().execute("groups", { groups });
    return JSON.parse((result.content[0] as { text: string }).text) as {
      tools: string[];
      unloadedTools?: string[];
      withheld?: Array<{ name: string; reason: string }>;
    };
  };
  return { deps, state, names, discovery, get, catalog: buildAgentTools(scope, deps).map((tool) => tool.name) };
}

describe("every tool is at hand or in a group", () => {
  for (const scope of scopes)
    test(scope.kind, () => {
      const { names, catalog } = conversation(scope);
      const grouped = new Set<string>(Object.values(TOOL_GROUPS).flatMap((group) => group.tools));
      const present = new Set(names());
      expect(catalog.filter((name) => !present.has(name) && !grouped.has(name))).toEqual([]);
    });

  test("a group names only tools that exist somewhere", () => {
    const { deps } = createInMemoryDeps();
    const known = new Set(scopes.flatMap((scope) => buildAgentTools(scope, deps).map((tool) => tool.name)));
    for (const group of Object.values(TOOL_GROUPS))
      for (const name of group.tools) expect([...known, ...PLUGIN_SERVICE_TOOLS]).toContain(name);
  });
});

describe("getting a group", () => {
  for (const scope of scopes)
    test(`${scope.kind}: each group brings its tools, or says why not`, async () => {
      const index = conversation(scope).discovery().description;
      for (const name of TOOL_GROUP_NAMES) {
        if (!index.includes(`- ${name}: `)) continue;
        const { get, names } = conversation(scope);
        const answer = await get(name);
        expect(names()).toEqual(expect.arrayContaining(answer.tools));
        const answered = [...answer.tools, ...(answer.withheld ?? []).map((entry) => entry.name)].sort();
        expect(answered).toEqual(TOOL_GROUPS[name].tools.filter((tool) => !PLUGIN_SERVICE_TOOLS.includes(tool)).sort());
      }
    });

  test("several groups come in one call", async () => {
    const { get, names } = conversation(scopes[1]!);
    await get("organize", "settings");
    expect(names()).toEqual(expect.arrayContaining(["update_book", "manage_collection", "update_settings"]));
  });

  test("a book conversation is told that collections belong to the global assistant", async () => {
    const { get } = conversation(scopes[0]!);
    const { tools, withheld } = await get("organize");
    expect(tools).toContain("update_book");
    expect(withheld).toContainEqual(
      expect.objectContaining({ name: "manage_collection", reason: "only-in-the-global-assistant" }),
    );
  });

  test("a group that exists only in the other conversation is not offered", () => {
    expect(conversation(scopes[0]!).discovery().description).not.toContain("- conversations:");
    expect(conversation(scopes[1]!).discovery().description).toContain("- conversations:");
  });

  test("the index is the same in every request, whatever is loaded", async () => {
    const { get, discovery } = conversation(scopes[0]!);
    const before = JSON.stringify([discovery().description, discovery().parameters]);
    await get("settings", "marks");
    expect(JSON.stringify([discovery().description, discovery().parameters])).toBe(before);
  });

  test("an unknown group, too many, or a group with a query is refused", async () => {
    const { discovery } = conversation(scopes[1]!);
    for (const input of [
      { groups: ["nothing"] },
      { groups: TOOL_GROUP_NAMES.slice(0, MAX_GROUPS_PER_CALL + 1) },
      { groups: ["settings"], query: "theme" },
    ])
      await expect(discovery().execute("bad", input)).rejects.toThrow();
  });
});

test("a message with a passage attached has the marking tools from the first request; others do not", () => {
  const plain = conversation(scopes[0]!);
  preloadForMessage(plain.state.loadout, { attachments: [] });
  expect(plain.names()).not.toContain("create_annotation");
  const selected = conversation(scopes[0]!);
  preloadForMessage(selected.state.loadout, { attachments: [{ text: "x" }] });
  expect(selected.names()).toEqual(expect.arrayContaining([...TOOL_GROUPS.marks.tools]));
});
