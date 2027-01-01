import { expect, test } from "bun:test";
import type { Id } from "@read-aware/core";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildBookContentTools } from "./book-content-tools";

test("a book conversation checks its own book, the global one names books or asks for what is missing", async () => {
  const { deps } = createInMemoryDeps({ books: [{ id: "book" as Id, title: "Book" }] });
  const asked: unknown[] = [];
  const check = deps.library.checkBookFiles;
  deps.library.checkBookFiles = async (ids, signal) => {
    asked.push(ids);
    return check(ids, signal);
  };
  const book = buildBookContentTools({ kind: "book", bookId: "book" as Id }, deps)[0]!;
  const global = buildBookContentTools({ kind: "global", threadId: "thread" }, deps)[0]!;
  const result = await book.execute("check", {});
  expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("on-device") });
  await global.execute("check", { bookIds: ["book"] });
  await global.execute("check", {});
  expect(asked).toEqual([["book"], ["book"], undefined]);
  await expect(book.execute("check", { bookIds: ["other"] })).rejects.toMatchObject({ code: "memory/forbidden" });
});
