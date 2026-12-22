/** What upkeep may do to the memories it read: every refused change, and each accepted one's exact effect. */
import { describe, expect, test } from "bun:test";
import type { MemoryRecord, MemorySnapshot } from "@read-aware/core";
import type { MemoryChange } from "../ports";
import { decayChanges } from "./decay";
import { planMemoryMaintenance } from "./maintenance-plan";

const NOW = Date.parse("2026-12-23T00:00:00.000Z");
const DAY = 86_400_000;
const memory = (id: string, patch: Partial<MemoryRecord> = {}): MemoryRecord => ({
  id,
  scope: "user",
  kind: "fact",
  content: id,
  importance: 0.5,
  evidenceCount: 1,
  pinned: false,
  status: "active",
  createdAt: new Date(NOW - 100 * DAY).toISOString(),
  updatedAt: new Date(NOW - 100 * DAY).toISOString(),
  ...patch,
});
const read = (...memories: MemoryRecord[]): MemorySnapshot[] =>
  memories.map((record) => ({ memory: record, revision: `r-${record.id}` }));
const plan = (changes: MemoryChange[], ...memories: MemoryRecord[]) =>
  planMemoryMaintenance(changes, read(...memories));
const refusal = (changes: MemoryChange[], ...memories: MemoryRecord[]) => {
  try {
    plan(changes, ...memories);
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return null;
};

describe("what fades", () => {
  const changes = (patch: Partial<MemoryRecord>) => decayChanges([memory("m", patch)], NOW);
  const aged = (ms: number) => new Date(NOW - ms).toISOString();

  test("a memory untouched for thirty days, to the millisecond, and never a pinned one", () => {
    expect(changes({ updatedAt: aged(30 * DAY - 1) })).toEqual([]);
    expect(changes({ updatedAt: aged(30 * DAY) })).toEqual([{ type: "decay", id: "m", importance: 0.425 }]);
    expect(changes({ updatedAt: aged(30 * DAY), pinned: true })).toEqual([]);
  });

  test("below 0.15 it is forgotten, unless it was seen twice", () => {
    // 0.177 × 0.85 rounds to 0.150, 0.176 × 0.85 to 0.150, 0.175 × 0.85 to 0.149.
    expect(changes({ importance: 0.177 })).toEqual([{ type: "decay", id: "m", importance: 0.15 }]);
    expect(changes({ importance: 0.175 })).toEqual([{ type: "forget", id: "m" }]);
    expect(changes({ importance: 0.175, evidenceCount: 2 })).toEqual([{ type: "decay", id: "m", importance: 0.149 }]);
  });

  test("a memory with nothing left to lose is left alone", () => {
    expect(changes({ importance: 0, evidenceCount: 2 })).toEqual([]);
    expect(changes({ importance: 0.001, evidenceCount: 2 })).toEqual([]);
  });
});

test("a merge retires one memory and strengthens the other, never past full importance", () => {
  const { conditions, events, rows } = plan(
    [{ type: "supersede", id: "old", byId: "kept" }],
    memory("old"),
    memory("kept", { importance: 0.95, evidenceCount: 2 }),
  );
  expect(conditions).toEqual([
    { memoryId: "old", revision: "r-old" },
    { memoryId: "kept", revision: "r-kept" },
  ]);
  expect(events).toEqual([
    { type: "memory.superseded", payload: { memoryId: "old", bySupersedingId: "kept" } },
    { type: "memory.revised", payload: { memoryId: "kept", evidenceCount: 3, importance: 1 } },
  ]);
  expect(rows).toMatchObject([
    { id: "old", status: "superseded" },
    { id: "kept", status: "active", evidenceCount: 3, importance: 1 },
  ]);
});

test("a merge never takes a pinned memory, nor one merged into itself, a stranger or a retired one", () => {
  const merge = (byId?: string): MemoryChange[] => [{ type: "supersede", id: "old", byId } as MemoryChange];
  expect(refusal(merge("kept"), memory("old", { pinned: true }), memory("kept"))).toBe("memory/invalid-input");
  expect(refusal(merge("old"), memory("old"))).toBe("memory/invalid-input");
  expect(refusal(merge("gone"), memory("old"))).toBe("memory/invalid-input");
  expect(refusal(merge(undefined), memory("old"))).toBe("memory/invalid-input");
  expect(refusal(merge("kept"), memory("old"), memory("kept", { status: "forgotten" }))).toBe("memory/invalid-input");
  // A pinned memory may take another in.
  expect(refusal(merge("kept"), memory("old"), memory("kept", { pinned: true }))).toBeNull();
});

test("a book's memory is promoted only out of its book, and only once seen three times", () => {
  const promote = (scope: string): MemoryChange[] => [{ type: "promote", id: "m", scope } as MemoryChange];
  const inBook = (evidenceCount: number) => memory("m", { scope: "book:walden", evidenceCount });
  for (const scope of ["user", "global"]) {
    const { events, rows } = plan(promote(scope), inBook(3));
    expect(events as unknown).toEqual([{ type: "memory.revised", payload: { memoryId: "m", scope } }]);
    expect(rows[0]!.scope as string).toBe(scope);
  }
  expect(refusal(promote("user"), inBook(2))).toBe("memory/invalid-input");
  expect(refusal(promote("book:emma"), inBook(3))).toBe("memory/invalid-input");
  expect(refusal(promote("global"), memory("m", { evidenceCount: 3 }))).toBe("memory/invalid-input");
});

test("fading only lowers importance, never below nothing, and leaves pinned memories alone", () => {
  const fade = (importance: number): MemoryChange[] => [{ type: "decay", id: "m", importance }];
  expect(plan(fade(0), memory("m")).events).toEqual([
    { type: "memory.revised", payload: { memoryId: "m", importance: 0 } },
  ]);
  for (const importance of [0.5, 0.6, -0.01, Number.NaN, Number.NEGATIVE_INFINITY])
    expect(refusal(fade(importance), memory("m"))).toBe("memory/invalid-input");
  expect(refusal(fade(0.1), memory("m", { pinned: true }))).toBe("memory/invalid-input");
});

test("only an unpinned memory is forgotten", () => {
  const { events, rows } = plan([{ type: "forget", id: "m" }], memory("m"));
  expect(events).toEqual([{ type: "memory.forgotten", payload: { memoryId: "m", reason: "decay" } }]);
  expect(rows[0]!.status).toBe("forgotten");
  expect(refusal([{ type: "forget", id: "m" }], memory("m", { pinned: true }))).toBe("memory/invalid-input");
});

test("changes are judged in turn: what one retired, the next can't touch", () => {
  const forget: MemoryChange = { type: "forget", id: "m" };
  expect(refusal([forget, forget], memory("m"))).toBe("memory/conflict");
  expect(refusal([forget])).toBe("memory/conflict");
  expect(refusal([forget], memory("m", { status: "superseded" }))).toBe("memory/conflict");
  expect(refusal([], memory("m"), memory("m"))).toBe("memory/invalid-input");
});

test("planning leaves the rows it read as they were", () => {
  const snapshots = read(memory("m"));
  planMemoryMaintenance([{ type: "forget", id: "m" }], snapshots);
  expect(snapshots).toEqual(read(memory("m")));
});
