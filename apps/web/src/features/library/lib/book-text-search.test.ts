import { expect, spyOn, test } from "bun:test";
import { AppError, searchChaptersAsync, type BookTextSearch, type ChapterLike } from "@read-aware/core";
import { MAX_SHELF_SEARCH_BOOKS, searchBookText, searchShelfText, type BookTextSearchSource } from "./book-text-search";
import type { BookTextSearchInput, ShelfTextSearchInput } from "./book-text-storage";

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
  const shelfInputs: Omit<ShelfTextSearchInput, "virtualVersions">[] = [];
  const source: BookTextSearchSource = {
    search: async (id, input, signal) => {
      calls.push(`search:${id}`);
      inputs.push(input);
      return scan(chapters, input, signal);
    },
    searchShelf: async (input, signal) => {
      calls.push("shelf");
      shelfInputs.push(input);
      const hits = (await scan(chapters, input, signal)).map((hit) => ({ ...hit, bookId: "a" }));
      return { hits, searched: 1, withoutText: 2, notReached: 0, truncated: false };
    },
  };
  return { source, calls, inputs, shelfInputs };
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

test("a shelf search is one call that prepares no text, and reports what it covered", async () => {
  const { source, calls, shelfInputs } = fixture();
  expect(await searchBookText(source, { queries: ["alpha", " alpha "], limit: 4 })).toMatchObject([
    { bookId: "a", chapterIndex: 0 },
    { bookId: "a", chapterIndex: 1 },
  ]);
  expect(await searchShelfText(source, { queries: ["alpha"], bookIds: ["b", "a", "b"] })).toMatchObject({
    searched: 1,
    withoutText: 2,
  });
  expect(shelfInputs).toEqual([
    { queries: ["alpha"], limit: 4, bookIds: null },
    { queries: ["alpha"], limit: 16, bookIds: ["b", "a"] },
  ]);
  expect(calls).toEqual(["shelf", "shelf"]);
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
  for (const bookIds of [[], [""], "a", Array(MAX_SHELF_SEARCH_BOOKS + 1).fill("a")])
    await expect(
      searchShelfText(source, { queries: ["a"], bookIds } as Parameters<typeof searchShelfText>[1]),
    ).rejects.toMatchObject({ code: "library/invalid-query" });
  expect(calls).toEqual([]);
});

test("read failures are not empty results or partially successful shelf searches", async () => {
  const { source } = fixture();
  const failure = new AppError("db/locked", "injected");
  source.search = async () => {
    throw failure;
  };
  await expect(searchBookText(source, { queries: ["a"], bookId: "a" })).rejects.toBe(failure);
  source.searchShelf = async () => {
    throw failure;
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
  const { searchShelf } = source;
  source.searchShelf = async (input) => {
    controller.abort();
    return searchShelf(input);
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
      source.searchShelf = async (input, signal) => {
        calls.push("shelf");
        await scan(huge, input, signal);
        throw new Error("finished");
      };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 0);
      try {
        await expect(searchBookText(source, { queries: ["missing"], bookId }, controller.signal)).rejects.toMatchObject(
          { code: "library/cancelled" },
        );
        expect(calls).toEqual(bookId ? [] : ["shelf"]);
      } finally {
        clearTimeout(timer);
      }
    }
  } finally {
    clock.mockRestore();
  }
});
