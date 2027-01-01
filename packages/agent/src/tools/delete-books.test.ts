import { expect, test } from "bun:test";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildDeleteBooksTool } from "./delete-books";

const scope = { kind: "global" as const, threadId: "batch-test" };
const seed = () =>
  createInMemoryDeps({
    books: [
      { id: "a", title: "Alpha" },
      { id: "b", title: "Beta" },
    ],
  });

test("batch uses one approval listing all titles, snapshots IDs, and calls one batch command", async () => {
  const { deps, stores } = seed(),
    input = ["a", "b", "a"];
  let calls = 0;
  const remove = deps.library.removeBooks;
  deps.library.removeBooks = async (ids) => {
    calls++;
    expect(ids).toEqual(["a", "b"]);
    return remove(ids);
  };
  deps.interactions.request = async (request) => {
    stores.interactions.push(request);
    input.splice(0, input.length, "unapproved");
    return { optionId: "approve" };
  };
  const result = await buildDeleteBooksTool(scope, deps).execute("batch", { bookIds: input });
  expect(calls).toBe(1);
  expect(stores.books).toHaveLength(0);
  expect(stores.interactions).toHaveLength(1);
  expect(stores.interactions[0]).toMatchObject({ action: "delete-books", subject: "1. Alpha\n2. Beta" });
  expect(result.content[0]).toMatchObject({
    type: "text",
    text: JSON.stringify({
      deleted: true,
      titles: ["Alpha", "Beta"],
      bookIds: ["a", "b"],
      committed: true,
      files: { status: "released" },
    }),
  });
});

test("decline, cancellation and unknown IDs never mutate a batch", async () => {
  for (const option of ["decline", "cancel", "abort"]) {
    const { deps, stores } = seed(),
      abort = new AbortController();
    deps.interactions.request = async () => {
      if (option === "abort") abort.abort();
      return option === "cancel" ? { cancelled: true } : { optionId: option === "decline" ? "decline" : "approve" };
    };
    const pending = buildDeleteBooksTool(scope, deps).execute("batch", { bookIds: ["a", "b"] }, abort.signal);
    if (option === "abort") await expect(pending).rejects.toThrow();
    else await pending;
    expect(stores.books).toHaveLength(2);
  }
  const { deps, stores } = seed();
  await expect(
    buildDeleteBooksTool(scope, deps).execute("missing", { bookIds: ["a", "missing"] }),
  ).rejects.toMatchObject({ code: "library/book-not-found" });
  expect(stores.interactions).toHaveLength(0);
  expect(stores.books).toHaveLength(2);
});

test("a file the system would not give up is reported, not hidden", async () => {
  const { deps } = seed();
  deps.library.removeBooks = async (bookIds) => ({
    bookIds,
    committed: true,
    files: { status: "pending", errorCode: "fs/permission" },
  });
  const result = await buildDeleteBooksTool(scope, deps).execute("batch", { bookIds: ["a", "b"] });
  expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({
    deleted: true,
    files: { status: "pending", errorCode: "fs/permission" },
  });
});

test("a book conversation removes its own book, under its bare title, and no other", async () => {
  const { deps, stores } = seed();
  const tool = buildDeleteBooksTool({ kind: "book", bookId: "a" }, deps);
  await expect(tool.execute("other", { bookIds: ["b"] })).rejects.toMatchObject({ code: "memory/forbidden" });
  expect(stores.interactions).toHaveLength(0);
  await tool.execute("own", {});
  expect(stores.interactions[0]).toMatchObject({ action: "delete-book", subject: "Alpha" });
  expect(stores.books.map((book) => book.id)).toEqual(["b"]);
});
