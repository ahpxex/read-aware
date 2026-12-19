import { expect, test } from "bun:test";
import type { Id } from "@read-aware/core";
import { createInMemoryDeps, seedMemory, type InMemorySeed } from "./fixtures";

// Eval repetitions build their deps from one seed. Ports change seeded rows in
// place, so a shared row let one run's writes reach the next, which then
// failed for correctly reporting the work as already done.
test("deps built from one seed never share its rows: a run's writes reach neither the seed nor the next run", async () => {
  const seed: InMemorySeed = {
    books: [{ id: "b1", title: "Book", starred: false }],
    annotations: [
      {
        kind: "note",
        id: "note-1" as Id,
        bookId: "b1" as Id,
        body: "First thought.",
        createdAt: "2026-08-01T00:00:00Z",
        updatedAt: "2026-08-01T00:00:00Z",
      },
    ],
    memories: [seedMemory({ id: "m1", scope: "user", content: "Reads slowly" })],
  };
  const pristine = structuredClone(seed);

  const first = createInMemoryDeps(seed);
  await first.deps.library.setBookStarred("b1", true);
  const expectedRevision = (await first.deps.annotations.inspectAnnotation("note-1"))!.revision;
  await first.deps.annotations.applyChanges([
    { op: "updateNote", annotationId: "note-1", body: "Revised thought.", expectedRevision },
  ]);
  const [memory] = await first.deps.memory.snapshotMemories();
  await first.deps.memory.reinforceMemory(memory!);
  expect(first.stores.books[0]!.starred).toBe(true);
  expect(first.stores.annotations[0]).toMatchObject({ body: "Revised thought." });
  expect(first.stores.memories[0]!.evidenceCount).toBe(2);

  expect(seed).toEqual(pristine);
  const second = createInMemoryDeps(seed);
  expect(second.stores.books[0]!.starred).toBe(false);
  expect(second.stores.annotations[0]).toMatchObject({ body: "First thought." });
  expect(second.stores.memories[0]!.evidenceCount).toBe(1);
});
