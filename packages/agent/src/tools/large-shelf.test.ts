/**
 * A library of ten thousand books through the tools that list, name and search
 * them: every answer stays a page the model can read, and a tool that is told
 * which books it is about does not read the others.
 */
import { expect, test } from "bun:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Id } from "@read-aware/core";
import type { RuntimeDeps } from "../ports";
import { createInMemoryDeps } from "../testing/fixtures";
import { PAGE_CHARS, pageOf } from "./paging";
import { buildBookMetadataTools } from "./book-metadata-tools";
import { buildBookTextTools } from "./book-text-tools";
import { buildThreadTools } from "./library-tools";
import { buildPresentTools } from "./present-tools";
import { buildShelfTools } from "./shelf-tools";

const COUNT = 10_000;
const GLOBAL = { kind: "global", threadId: "large" } as const;
const id = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}` as Id;

function library() {
  const { deps, stores } = createInMemoryDeps({
    books: Array.from({ length: COUNT }, (_, index) => ({
      id: id(index),
      title: `The Collected Letters, volume ${index}`,
      author: `Author ${index % 900}`,
      fileName: `collected-letters-${index}.epub`,
      collectionId: `collection-${index % 50}`,
      tags: [`tag ${index}`, "letters"],
      status: index % 10 ? ("unread" as const) : ("reading" as const),
    })),
    collections: Array.from({ length: 50 }, (_, index) => ({
      id: `collection-${index}`,
      name: `Collection ${index}`,
      createdAt: "2026-01-01T00:00:00.000Z",
    })),
    bookStats: Array.from({ length: COUNT }, (_, index) => ({
      bookId: id(index),
      status: index % 10 ? ("unread" as const) : ("reading" as const),
      progressPercent: 0,
      totalMs: index % 10 ? 0 : index * 1_000,
      daily: {},
      ...(index % 10 ? {} : { lastReadAt: new Date(1_700_000_000_000 - index * 1_000).toISOString() }),
    })),
  });
  const tools = new Map(
    [buildThreadTools, buildShelfTools, buildBookMetadataTools, buildPresentTools, buildBookTextTools]
      .flatMap((build): AgentTool[] =>
        build === buildPresentTools ? build(deps) : (build as typeof buildThreadTools)(GLOBAL, deps),
      )
      .map((tool) => [tool.name, tool]),
  );
  const call = async (name: string, params: object) => {
    const result = await tools.get(name)!.execute(name, params);
    const text = (result.content[0] as { text: string }).text;
    return { text, value: JSON.parse(text) };
  };
  return { deps, stores, call };
}

/** The whole-shelf read a tool about named books must not make. */
const forbidShelfRead = (deps: RuntimeDeps) => {
  deps.library.listBooks = async () => {
    throw new Error("read the whole shelf");
  };
};

test("a page ends at its budget, holds at least one item, and says where to continue", () => {
  const items = ["aaaa", "bbbb", "cccc"];
  expect(pageOf(items, { chars: 14 })).toEqual({ page: ["aaaa", "bbbb"], total: 3, nextOffset: 2 });
  expect(pageOf(items, { offset: 2, chars: 14 })).toEqual({ page: ["cccc"], total: 3, nextOffset: null });
  expect(pageOf(items, { chars: 1 }).page).toEqual(["aaaa"]);
  expect(pageOf(items, { limit: 1 }).nextOffset).toBe(1);
  expect(pageOf(items, { offset: 9 })).toEqual({ page: [], total: 3, nextOffset: null });
});

test("every listing of a large library is a bounded page that leads through the rest", async () => {
  const { call } = library();
  for (const [name, params, key, total] of [
    ["list_books", { limit: 500 }, "books", COUNT],
    ["get_reading_stats", { limit: 100 }, "books", COUNT / 10],
    ["manage_tags", { action: "list" }, "tags", COUNT + 1],
    ["list_collections", {}, "collections", 50],
  ] as const) {
    const { text, value } = await call(name, params);
    expect(text.length).toBeLessThan(PAGE_CHARS + 2_000);
    expect(value.total).toBe(total);
    const rows = value[key].length;
    expect(value.nextOffset).toBe(rows < total ? rows : null);
    if (value.nextOffset === null) continue;
    const next = (await call(name, { ...params, offset: value.nextOffset })).value;
    expect(next[key][0]).not.toEqual(value[key][0]);
  }
  const { value } = await call("list_collections", {});
  expect(value.collections[0]).toMatchObject({ name: "Collection 0", bookCount: COUNT / 50 });
  expect((await call("manage_tags", { action: "list", search: "TAG 999" })).value.total).toBe(11);
});

test("reading stats leave out books never read and order the others", async () => {
  const { call } = library();
  const recent = (await call("get_reading_stats", { limit: 2 })).value.books;
  expect(recent.map((book: { bookId: string }) => book.bookId)).toEqual([id(0), id(10)]);
  const longest = (await call("get_reading_stats", { limit: 1, sort: "time" })).value.books;
  expect(longest[0].bookId).toBe(id(9_990));
});

test("a tool that names its books reads those books only", async () => {
  const { deps, stores, call } = library();
  forbidShelfRead(deps);
  const named = [id(3), id(7_000)];
  expect((await call("update_book", { bookIds: named, starred: true })).value.updated).toBe(2);
  expect(stores.books[7_000]!.starred).toBe(true);
  expect((await call("tag_books", { bookIds: named, add: ["new"] })).value.books).toHaveLength(2);
  expect((await call("present_books", { bookIds: named })).value.presented).toEqual(named);
  await call("manage_collection", { action: "assign", bookIds: named, collectionId: "collection-1" });
  expect(stores.books[3]!.collectionId).toBe("collection-1");
  await expect(call("update_book", { bookIds: ["ghost"], starred: true })).rejects.toMatchObject({
    code: "library/book-not-found",
  });
});

test("a shelf search names the books it found and counts those it could not read", async () => {
  const { deps, stores, call } = library();
  forbidShelfRead(deps);
  stores.chapters.set(id(5), [{ title: "One", text: "A white whale." }]);
  stores.chapters.set(id(6), [{ title: "One", text: "A white whale again." }]);
  const { value } = await call("search_book_text", { queries: ["whale"] });
  expect(value.coverage).toEqual({ searchedBooks: 2, withoutText: COUNT - 2 });
  expect(value.hits.map((hit: { bookTitle: string }) => hit.bookTitle)).toEqual([
    "The Collected Letters, volume 5",
    "The Collected Letters, volume 6",
  ]);
  expect(value.truncated).toBeUndefined();
  const narrowed = (await call("search_book_text", { queries: ["whale"], bookIds: [id(6), id(7)] })).value;
  expect(narrowed.coverage).toEqual({ searchedBooks: 1, withoutText: 1 });
  expect(narrowed.hits).toHaveLength(1);
  await expect(call("search_book_text", { queries: ["whale"], bookId: id(5), bookIds: [id(6)] })).rejects.toThrow(
    "either bookId or bookIds",
  );
});

test("a search with more matches than it shows says so", async () => {
  const { stores, call } = library();
  const chapters = Array.from({ length: 20 }, () => ({ title: "One", text: "A white whale." }));
  stores.chapters.set(id(5), chapters);
  for (const params of [{ bookId: id(5) }, {}]) {
    const { value } = await call("search_book_text", { queries: ["whale"], ...params });
    expect(value.hits).toHaveLength(16);
    expect(value.truncated).toBe(true);
  }
});
