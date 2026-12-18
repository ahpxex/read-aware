import { expect, spyOn, test } from "bun:test";
import { AppError, searchChaptersAsync, type BookTextSearch, type ChapterLike } from "@read-aware/core";
import { searchBookText, type BookTextSearchSource } from "./book-text-search";
import type { BookTextSearchInput } from "./book-text-storage";

const scan = (chapters: ChapterLike[], input: BookTextSearchInput, signal?: AbortSignal) =>
  searchChaptersAsync(
    input.throughChapterIndex === undefined ? chapters : chapters.slice(0, input.throughChapterIndex + 1),
    input.queries,
    input.limit,
    signal,
  );

function fixture() {
  const calls: string[] = [];
  const chapters = [
    { title: "First", text: "alpha and beta are in the first chapter." },
    { title: "Second", text: "alpha beta belong to the second chapter." },
  ];
  const inputs: BookTextSearchInput[] = [];
  const source: BookTextSearchSource = {
    list: async () => {
      calls.push("list");
      return [{ id: "cold" }, { id: "a" }, { id: "b" }];
    },
    search: async (id, input, signal) => {
      calls.push(`search:${id}`);
      inputs.push(input);
      return scan(chapters, input, signal);
    },
    searchPersisted: async (id, input, signal) => {
      calls.push(`persisted:${id}`);
      inputs.push(input);
      return id === "cold" ? [] : scan(chapters, input, signal);
    },
  };
  return { source, calls, inputs };
}

test("single-book variants, chapter ceilings and empty safe range share matching", async () => {
  const { source, calls, inputs } = fixture();
  const hits = await searchBookText(source, { queries: ["alpha beta", "alpha beta"], bookId: "a" });
  expect(hits.map((hit) => [hit.bookId, hit.chapterIndex, hit.match])).toEqual([["a", 1, "exact"]]);
  expect(inputs[0]).toEqual({ queries: ["alpha beta"], limit: 16, throughChapterIndex: undefined });
  expect(await searchBookText(source, { queries: ["alpha beta"], bookId: "a", throughChapterIndex: 0 })).toMatchObject([
    { chapterIndex: 0, match: "partial" },
  ]);
  // A ceiling before the first chapter admits nothing and reads nothing.
  expect(await searchBookText(source, { queries: ["alpha"], bookId: "a", throughChapterIndex: -1 })).toEqual([]);
  expect(calls).toEqual(["search:a", "search:a"]);
});

test("shelf uses persisted text only, carries the remaining limit, and stops further reads", async () => {
  const { source, calls, inputs } = fixture();
  expect(await searchBookText(source, { queries: ["alpha"], limit: 1 })).toMatchObject([
    { bookId: "a", chapterIndex: 0 },
  ]);
  expect(calls).toEqual(["list", "persisted:cold", "persisted:a"]);
  inputs.length = 0;
  const all = await searchBookText(source, { queries: ["alpha"], limit: 4 });
  expect(all.map((hit) => hit.bookId)).toEqual(["a", "a", "b", "b"]);
  expect(inputs.map((input) => input.limit)).toEqual([4, 4, 2]);
});

test("rejects malformed and oversized requests before reading storage", async () => {
  const { source, calls } = fixture();
  for (const input of [
    null,
    {},
    { queries: [] },
    { queries: [" "] },
    { queries: [42] },
    { queries: Array(13).fill("a") },
    { queries: ["a".repeat(1025)] },
    ...[0, -1, 101, 1.5, NaN].map((limit) => ({ queries: ["a"], limit })),
    ...[null, "", 42].map((bookId) => ({ queries: ["a"], bookId })),
    { queries: ["a"], throughChapterIndex: 0 },
    { queries: ["a"], bookId: "b", throughChapterIndex: -2 },
  ])
    await expect(searchBookText(source, input as BookTextSearch)).rejects.toMatchObject({
      code: "library/invalid-query",
    });
  expect(calls).toEqual([]);
});

test("read failures are not empty results or partially successful shelf searches", async () => {
  const { source } = fixture();
  const failure = new AppError("db/locked", "injected");
  source.search = async () => {
    throw failure;
  };
  await expect(searchBookText(source, { queries: ["a"], bookId: "a" })).rejects.toBe(failure);
  source.searchPersisted = async (id, input) => {
    if (id === "b") throw failure;
    return scan([{ text: "alpha" }], input);
  };
  await expect(searchBookText(source, { queries: ["alpha"] })).rejects.toBe(failure);
});

test("abort before work or during an awaited read rejects without publishing late text", async () => {
  const { source, calls } = fixture();
  await expect(searchBookText(source, { queries: ["a"] }, AbortSignal.abort())).rejects.toMatchObject({
    code: "library/cancelled",
  });
  expect(calls).toEqual([]);
  const controller = new AbortController();
  source.searchPersisted = async (_id, input) => {
    controller.abort();
    return scan([{ text: "alpha" }], input);
  };
  await expect(searchBookText(source, { queries: ["alpha"] }, controller.signal)).rejects.toMatchObject({
    code: "library/cancelled",
  });
});

test("single-book and shelf scans receive cancellation inside matching without starting another read", async () => {
  let time = 0;
  const clock = spyOn(performance, "now").mockImplementation(() => (time += 1));
  try {
    for (const bookId of ["a", undefined]) {
      const { source, calls } = fixture();
      const huge = [{ text: "x".repeat(1000000) }];
      source.search = async (_id, input, signal) => scan(huge, input, signal);
      source.searchPersisted = async (id, input, signal) => {
        calls.push(id);
        return scan(huge, input, signal);
      };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 0);
      try {
        await expect(searchBookText(source, { queries: ["missing"], bookId }, controller.signal)).rejects.toMatchObject(
          { code: "library/cancelled" },
        );
        expect(calls).toEqual(bookId ? [] : ["list", "cold"]);
      } finally {
        clearTimeout(timer);
      }
    }
  } finally {
    clock.mockRestore();
  }
});
