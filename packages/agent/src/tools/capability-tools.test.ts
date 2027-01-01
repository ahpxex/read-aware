import { expect, test } from "bun:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ThreadScope } from "../thread-scope";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildAgentTools } from "./registry";
import { buildCapabilityTool } from "./capability-tools";
import { obj } from "@earendil-works/pi-schema";

type Entry = {
  name?: string;
  source?: string;
  textTruncated?: boolean;
};
type Page = {
  revision: string;
  items: Entry[];
  total: number;
  nextOffset: number | null;
  semantics: string;
  scope: string;
};
const scopes: ThreadScope[] = [
  { kind: "book", bookId: "book" },
  { kind: "global", threadId: "thread" },
];
function parse(result: Awaited<ReturnType<AgentTool["execute"]>>): Page {
  const content = result.content[0];
  if (content?.type !== "text") throw new Error("Expected text");
  expect(content.text.length).toBeLessThan(16_000);
  return JSON.parse(content.text);
}
const extension = (name: string, description = "Extension metadata"): AgentTool => ({
  name,
  description,
  label: "Extension",
  parameters: obj({}),
  execute: async () => {
    throw new Error("Discovery must not execute tools");
  },
});

test("scope catalogs exactly match registered tools, include extensions and survive per-request rebuilds", async () => {
  for (const scope of scopes) {
    const { deps } = createInMemoryDeps();
    let builds = 0;
    deps.extraTools = (received) => {
      expect(received).toBe(scope);
      builds++;
      return [extension(`plugin_${scope.kind}_lookup`)];
    };
    const all: Entry[] = [];
    let offset: number | null = 0,
      revision: string | undefined;
    while (offset !== null) {
      const registered = buildAgentTools(scope, deps);
      const before = builds;
      const tool = registered.find((tool) => tool.name === "get_host_capabilities")!;
      const page = parse(await tool.execute("catalog", { offset, revision }));
      expect(builds).toBe(before);
      expect(page.scope).toBe(scope.kind);
      expect(page.semantics).toContain("not-live-readiness");
      if (revision) expect(page.revision).toBe(revision);
      revision = page.revision;
      offset = page.nextOffset;
      all.push(...page.items);
      if (offset === null)
        expect(all.map((entry) => entry.name ?? "").sort()).toEqual(registered.map((tool) => tool.name).sort());
    }
    expect(all.find((entry) => entry.name === `plugin_${scope.kind}_lookup`)?.source).toBe("extension");
    expect(all.find((entry) => entry.name === "get_host_capabilities")?.source).toBe("host");
    expect(all.some((entry) => entry.name === "list_books")).toBe(scope.kind === "global");
  }
});

test("changed request scope, metadata or query rejects continuation rather than skipping entries", async () => {
  const first = buildCapabilityTool(scopes[0], [], [extension("plugin_one")]);
  const page = parse(await first.execute("first", { limit: 1 }));
  const next = { offset: page.nextOffset, revision: page.revision };
  await expect(
    buildCapabilityTool(scopes[1], [], [extension("plugin_one")]).execute("scope", next),
  ).rejects.toMatchObject({ code: "ai/capability-catalog-changed" });
  await expect(buildCapabilityTool(scopes[0], [], []).execute("retired", next)).rejects.toMatchObject({
    code: "ai/capability-catalog-changed",
  });
  await expect(
    buildCapabilityTool(scopes[0], [], [extension("plugin_one", "Changed")]).execute("metadata", next),
  ).rejects.toMatchObject({ code: "ai/capability-catalog-changed" });
  await expect(first.execute("filter", { ...next, query: "one" })).rejects.toMatchObject({
    code: "ai/capability-catalog-changed",
  });
  expect(parse(await first.execute("none", { query: "absent_name" })).items).toEqual([]);
});

test("discovery validates its own boundary and honors cancellation", async () => {
  const tool = buildCapabilityTool(scopes[0], [], []);
  for (const input of [
    null,
    [],
    { groups: ["private"] },
    { groups: "settings" },
    { groups: ["settings"], query: "theme" },
    { offset: -1 },
    { limit: 0 },
    { limit: 21 },
    { limit: 1.5 },
    { query: "x".repeat(121) },
    { revision: "old" },
  ]) {
    await expect(tool.execute("invalid", input)).rejects.toMatchObject({ code: "ai/invalid-capability-query" });
  }
  const owner = new AbortController();
  owner.abort(new Error("cancelled"));
  await expect(tool.execute("cancelled", {}, owner.signal)).rejects.toThrow("cancelled");
});

test("escaped extension metadata is paged by actual JSON size and oversized entries fail explicitly", async () => {
  const extensions = Array.from({ length: 20 }, (_, index) => extension(`plugin_${index}`, "\u0000".repeat(1000)));
  const tool = buildCapabilityTool(scopes[0], [], extensions);
  let offset: number | null = 0,
    revision: string | undefined;
  const all: Entry[] = [];
  while (offset !== null) {
    const page = parse(await tool.execute("page", { query: "plugin_", limit: 20, offset, revision }));
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.length).toBeLessThan(20);
    expect(page.items.every((entry) => entry.textTruncated)).toBe(true);
    all.push(...page.items);
    offset = page.nextOffset;
    revision = page.revision;
  }
  expect(all.map((entry) => entry.name ?? "").sort()).toEqual(extensions.map((tool) => tool.name).sort());
  const oversized = buildCapabilityTool(scopes[0], [], [extension("z".repeat(13_000))]);
  const first = parse(await oversized.execute("first", {}));
  await expect(
    oversized.execute("oversized", { offset: first.nextOffset, revision: first.revision }),
  ).rejects.toMatchObject({ code: "ai/capability-catalog-unavailable" });
});

test("a later page needs no revision; a revision from another query is refused with what to do", async () => {
  const extensions = Array.from({ length: 15 }, (_, index) => extension(`plugin_page_${index}`));
  const tool = buildCapabilityTool(scopes[0], [], extensions);
  // Models page with the offset alone; that reads the current ranking rather than failing.
  const second = parse(await tool.execute("second", { query: "plugin", offset: 10 }));
  expect(second.items).toHaveLength(5);
  expect(second.nextOffset).toBeNull();
  const other = parse(await tool.execute("other", { query: "page" }));
  await expect(
    tool.execute("stale", {
      query: "plugin",
      offset: 10,
      revision: other.revision.replace(/.$/, "0"),
    }),
  ).rejects.toMatchObject({ code: "ai/capability-catalog-changed" });
});
