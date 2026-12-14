import { expect, test } from "bun:test";
import type { MemoryRecord, MemorySnapshot } from "@read-aware/core";
import { seedMemory } from "../testing/fixtures";
import { consolidationListingLine, planConsolidationBatches, type ConsolidationLimits } from "./consolidation-batches";

const snap = (partial: Partial<MemoryRecord> & Pick<MemoryRecord, "id" | "scope" | "content">): MemorySnapshot => ({
  memory: seedMemory(partial),
  revision: `r-${partial.id}`,
});
const ids = (snapshots: MemorySnapshot[]) => snapshots.map((snapshot) => snapshot.memory.id).sort();
const LIMITS: ConsolidationLimits = { chars: 100_000, rows: 20 };

function store(books: number, perBook: number, anchors = 2): MemorySnapshot[] {
  return [
    ...Array.from({ length: anchors }, (_, i) =>
      snap({ id: `a${i}`, scope: i % 2 ? "global" : "user", content: `Anchor ${i}` }),
    ),
    ...Array.from({ length: books * perBook }, (_, i) =>
      snap({ id: `m${String(i).padStart(3, "0")}`, scope: `book:b${i % books}`, content: `Note ${i}` }),
    ),
  ];
}

test("a store that fits one call is one batch of every memory", () => {
  const snapshots = store(3, 5);
  const batches = planConsolidationBatches(snapshots, LIMITS);
  expect(batches).toHaveLength(1);
  expect(ids(batches[0]!.snapshots)).toEqual(ids(snapshots));
  expect(planConsolidationBatches([], LIMITS)).toEqual([]);
});

test("a split store covers every memory, carries the anchors and stays within its limits", () => {
  const snapshots = store(12, 4);
  const batches = planConsolidationBatches(snapshots, LIMITS);
  expect(batches.length).toBeGreaterThan(1);
  const covered = new Set(batches.flatMap((batch) => ids(batch.snapshots)));
  expect([...covered].sort()).toEqual(ids(snapshots));
  for (const batch of batches) {
    expect(batch.snapshots.length).toBeLessThanOrEqual(LIMITS.rows);
    expect(ids(batch.snapshots)).toEqual(expect.arrayContaining(["a0", "a1"]));
    // A book is never split across batches while it fits beside the anchors.
    const scopes = new Set(batch.snapshots.map((snapshot) => snapshot.memory.scope));
    for (const scope of scopes)
      if (scope.startsWith("book:"))
        expect(batch.snapshots.filter((s) => s.memory.scope === scope)).toHaveLength(
          snapshots.filter((s) => s.memory.scope === scope).length,
        );
  }
});

test("a change in one book changes only its own batch, and time-only decay changes none", () => {
  const snapshots = store(12, 4);
  const before = planConsolidationBatches(snapshots, LIMITS).map((batch) => batch.key);
  const added = [...snapshots, snap({ id: "m999", scope: "book:b3", content: "A new note" })];
  const after = planConsolidationBatches(added, LIMITS).map((batch) => batch.key);
  expect(after.length).toBe(before.length);
  expect(after.filter((key) => !before.includes(key))).toHaveLength(1);
  const decayed = snapshots.map((snapshot) => ({
    memory: { ...snapshot.memory, importance: 0.1, updatedAt: "2026-12-01T00:00:00Z" },
    revision: `${snapshot.revision}-decayed`,
  }));
  expect(planConsolidationBatches(decayed, LIMITS).map((batch) => batch.key)).toEqual(before);
});

test("anchors over half a batch are judged among themselves, and book batches carry the strongest", () => {
  const anchors = Array.from({ length: 14 }, (_, i) =>
    snap({
      id: `a${String(i).padStart(2, "0")}`,
      scope: "user",
      content: `Anchor ${i}`,
      evidenceCount: i === 13 ? 9 : 1,
    }),
  );
  const pinned = snap({ id: "a-pinned", scope: "global", content: "Pinned", pinned: true });
  const books = Array.from({ length: 6 }, (_, i) => snap({ id: `m${i}`, scope: "book:b", content: `Note ${i}` }));
  const batches = planConsolidationBatches([...anchors, pinned, ...books], LIMITS);
  const anchorOnly = batches.filter((batch) => batch.snapshots.every((s) => !s.memory.scope.startsWith("book:")));
  expect(new Set(anchorOnly.flatMap((batch) => ids(batch.snapshots)))).toEqual(new Set(ids([...anchors, pinned])));
  const bookBatches = batches.filter((batch) => batch.snapshots.some((s) => s.memory.scope === "book:b"));
  expect(bookBatches).toHaveLength(1);
  const carried = bookBatches[0]!.snapshots.filter((s) => !s.memory.scope.startsWith("book:"));
  expect(carried.length).toBe(LIMITS.rows / 2);
  expect(ids(carried)).toEqual(expect.arrayContaining(["a-pinned", "a13"]));
});

test("a memory too large to sit beside the anchors is judged on its own, never over the limit", () => {
  const anchors = Array.from({ length: 4 }, (_, i) =>
    snap({ id: `a${i}`, scope: "user", content: "x".repeat(12_000) }),
  );
  const huge = snap({ id: "huge", scope: "book:b", content: "y".repeat(70_000) });
  const small = snap({ id: "small", scope: "book:c", content: "Note" });
  const batches = planConsolidationBatches([...anchors, huge, small], LIMITS);
  for (const batch of batches) {
    const chars = batch.snapshots.reduce((sum, s) => sum + consolidationListingLine(s.memory).length + 1, 0);
    expect(chars).toBeLessThanOrEqual(LIMITS.chars);
  }
  expect(batches.find((batch) => ids(batch.snapshots).includes("huge"))!.snapshots).toHaveLength(1);
  expect(ids(batches.find((batch) => ids(batch.snapshots).includes("small"))!.snapshots)).toEqual(
    expect.arrayContaining(["a0", "a1", "a2", "a3"]),
  );
});
