import { expect, test } from "bun:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import type { MemoryRecord } from "@read-aware/core";
import { createInMemoryDeps, seedMemory } from "../testing/fixtures";
import { ConsolidationCheckpoint } from "./consolidation-checkpoint";
import { runConsolidationPass, type RunConsolidationInput } from "./consolidation";
import { planConsolidationBatches } from "./consolidation-batches";
import type { CompleteFn } from "../models/complete";

const MODEL = {} as RunConsolidationInput["model"];

test("failed judgments retry without new writes, while valid no-op judgments settle", async () => {
  const { deps } = createInMemoryDeps({
    memories: ["a", "b"].map((id) =>
      seedMemory({ id, scope: "user", content: id, updatedAt: new Date().toISOString() }),
    ),
  });
  const checkpoint = new ConsolidationCheckpoint();
  const snapshots = await deps.memory.snapshotMemories();
  const base = { memory: deps.memory, model: MODEL, snapshots, checkpoint };
  for (const complete of [
    async () => {
      throw Error("offline");
    },
    async () => fauxAssistantMessage("not json"),
    async () => fauxAssistantMessage("true"),
    async () => fauxAssistantMessage("{}", { stopReason: "error" }),
    async () => fauxAssistantMessage("{}", { stopReason: "aborted" }),
    async () => fauxAssistantMessage("{}", { stopReason: "length" }),
    async () => fauxAssistantMessage("{}", { stopReason: "toolUse" }),
  ]) {
    const result = await runConsolidationPass({ ...base, complete });
    expect(result.judgmentSucceeded).toBe(false);
    expect(checkpoint.needed(snapshots, Date.now())).toBe(true);
  }
  const valid = await runConsolidationPass({ ...base, complete: async () => fauxAssistantMessage("{}") });
  expect(valid.judgmentSucceeded).toBe(true);
  expect(checkpoint.needed([...snapshots].reverse(), Date.now())).toBe(false);
});

test("failed judgment does not hide committed decay or suppress its next retry", async () => {
  const now = Date.now();
  const { deps } = createInMemoryDeps({
    memories: ["a", "b"].map((id) =>
      seedMemory({
        id,
        scope: "user",
        content: id,
        importance: 0.6,
        updatedAt: new Date(now - 30 * 86_400_000).toISOString(),
      }),
    ),
  });
  const checkpoint = new ConsolidationCheckpoint();
  const base = { memory: deps.memory, model: MODEL, now, checkpoint };
  const failed = await runConsolidationPass({
    ...base,
    complete: async () => {
      throw Error("offline");
    },
  });
  expect(failed.report.decayed).toBe(2);
  expect(failed.snapshots.map((snapshot) => snapshot.memory.importance)).toEqual([0.51, 0.51]);
  const fresh = await deps.memory.snapshotMemories();
  expect(checkpoint.needed(fresh, now)).toBe(true);
  const retry = await runConsolidationPass({ ...base, complete: async () => fauxAssistantMessage("{}") });
  expect(retry.report.decayed).toBe(0);
  expect(checkpoint.needed(await deps.memory.snapshotMemories(), now)).toBe(false);
});

test("time-only decay commits without asking for another judgement", async () => {
  const start = Date.parse("2026-06-01T00:00:00Z");
  const { deps } = createInMemoryDeps({
    memories: ["a", "b"].map((id) =>
      seedMemory({ id, scope: "user", content: id, importance: 0.8, updatedAt: new Date(start).toISOString() }),
    ),
  });
  const checkpoint = new ConsolidationCheckpoint();
  let calls = 0;
  const complete: CompleteFn = async () => {
    calls++;
    return fauxAssistantMessage("{}");
  };
  await runConsolidationPass({ memory: deps.memory, model: MODEL, complete, now: start, checkpoint });
  expect(calls).toBe(1);
  const later = start + 31 * 86_400_000;
  expect(checkpoint.needed(await deps.memory.snapshotMemories(), later)).toBe(true);
  const decayed = await runConsolidationPass({ memory: deps.memory, model: MODEL, complete, now: later, checkpoint });
  expect(decayed.report.decayed).toBe(2);
  expect(calls).toBe(1);
});

/** 1200 memories: past the 1000 rows one judgement call takes, so the store is split. */
function largeStore(now: number): MemoryRecord[] {
  const fresh = new Date(now).toISOString();
  return [
    seedMemory({ id: "anchor-keep", scope: "global", content: "Prefers annotated editions", updatedAt: fresh }),
    ...Array.from({ length: 1199 }, (_, i) =>
      seedMemory({
        id: `m-${String(i).padStart(4, "0")}`,
        scope: `book:b${i % 40}`,
        content: `Book note ${i}`,
        updatedAt: fresh,
      }),
    ),
  ];
}

test("a store past one call is judged one batch per tick, every batch reached despite one failing", async () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const { deps } = createInMemoryDeps({ memories: largeStore(now) });
  const batches = planConsolidationBatches(await deps.memory.snapshotMemories());
  expect(batches.length).toBeGreaterThan(2);
  const checkpoint = new ConsolidationCheckpoint();
  const listings: string[] = [];
  let failing: string | undefined;
  const complete: CompleteFn = async (_model, context) => {
    const listing = context.messages[0]!.content as string;
    listings.push(listing);
    // Every batch carries the global anchor alongside its books.
    expect(listing).toContain("anchor-keep [global]");
    failing ??= listing;
    return listing === failing ? fauxAssistantMessage("{}", { stopReason: "length" }) : fauxAssistantMessage("{}");
  };
  const tick = () => runConsolidationPass({ memory: deps.memory, model: MODEL, complete, now, checkpoint });
  while (listings.length < batches.length + 1) {
    expect(checkpoint.needed(await deps.memory.snapshotMemories(), now)).toBe(true);
    const before = listings.length;
    await tick();
    expect(listings.length - before).toBe(1);
  }
  // The failing batch came back only after every other batch had its turn, once each.
  expect(listings[listings.length - 1]).toBe(failing!);
  expect(new Set(listings.slice(0, -1)).size).toBe(batches.length);
});

test("a merge across scopes in a split store commits on its own two rows", async () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const { deps, stores } = createInMemoryDeps({ memories: largeStore(now) });
  const readSets: number[] = [];
  const apply = deps.memory.applyMemoryChanges;
  deps.memory.applyMemoryChanges = async (changes, snapshots, signal) => {
    readSets.push(snapshots.length);
    return apply(changes, snapshots, signal);
  };
  let merged = false;
  const pass = await runConsolidationPass({
    memory: deps.memory,
    model: MODEL,
    now,
    complete: async (_model, context) => {
      const drop = /^(m-\d{4}) \[book:b0\]/m.exec(context.messages[0]!.content as string)?.[1];
      if (!drop || merged) return fauxAssistantMessage("{}");
      merged = true;
      return fauxAssistantMessage(JSON.stringify({ merges: [{ keep: "anchor-keep", drop }] }));
    },
  });
  expect(pass.judgmentSucceeded).toBe(true);
  expect(pass.report.merged).toBe(1);
  expect(readSets).toEqual([2]);
  expect(stores.memories.find((memory) => memory.id === "anchor-keep")!.evidenceCount).toBe(2);
  expect(stores.memories.filter((memory) => memory.status === "superseded")).toHaveLength(1);
  expect(pass.snapshots).toHaveLength(1199);
});
