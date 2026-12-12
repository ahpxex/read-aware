import { expect, test } from "bun:test";
import { AppError, type Id } from "@read-aware/core";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildExportBookFilesTool } from "./export-book-files";

const global = { kind: "global" as const, threadId: "export-test" };
const seed = () =>
  createInMemoryDeps({
    books: [
      { id: "a", title: "Alpha" },
      { id: "b", title: "Beta" },
      { id: "c", title: "Gamma", fileOnDevice: false },
    ],
  });
const payload = (result: { content: Array<{ type: string; text?: string }> }) =>
  JSON.parse((result.content[0] as { text: string }).text);

test("one book is exported alone; several go to the port as one deduplicated batch with titles and counts", async () => {
  const { deps } = seed();
  const calls: string[][] = [];
  const port = deps.library.exportBookFiles;
  deps.library.exportBookFiles = async (ids, signal) => {
    calls.push([...ids]);
    return port(ids, signal);
  };
  const tool = buildExportBookFilesTool(global, deps);

  expect(payload(await tool.execute("one", { bookIds: ["a"] }))).toEqual({
    cancelled: false,
    exported: 1,
    unavailable: 0,
    failed: 0,
    results: [{ status: "exported", bookId: "a", title: "Alpha" }],
  });
  const many = payload(await tool.execute("many", { bookIds: ["a", "c", "a", "b"] }));
  expect(calls).toEqual([["a"], ["a", "c", "b"]]);
  expect(many).toMatchObject({ cancelled: false, exported: 2, unavailable: 1, failed: 0 });
  expect(many.results).toContainEqual({ status: "unavailable", bookId: "c", title: "Gamma" });
  // Names files, never paths.
  expect(JSON.stringify(many)).not.toContain("/");
});

test("a closed dialog, a busy export and an unknown book are reported without writing", async () => {
  const { deps } = seed();
  let exports = 0;
  deps.library.exportBookFiles = async () => {
    exports += 1;
    return { cancelled: true, results: [] };
  };
  const tool = buildExportBookFilesTool(global, deps);
  expect(payload(await tool.execute("cancel", { bookIds: ["a", "b"] }))).toEqual({
    cancelled: true,
    exported: 0,
    unavailable: 0,
    failed: 0,
    results: [],
  });

  deps.library.exportBookFiles = async () => {
    throw new AppError("library/export-busy", "another export is open");
  };
  await expect(tool.execute("busy", { bookIds: ["a"] })).rejects.toMatchObject({ code: "library/export-busy" });

  await expect(tool.execute("unknown", { bookIds: ["a", "nope"] })).rejects.toMatchObject({
    code: "library/book-not-found",
  });
  await expect(tool.execute("none", {})).rejects.toMatchObject({ code: "library/invalid-export" });
  expect(exports).toBe(1);
});

test("a book thread exports its own book by default and no other", async () => {
  const { deps } = seed();
  const tool = buildExportBookFilesTool({ kind: "book", bookId: "b" as Id }, deps);
  expect(payload(await tool.execute("own", {})).results).toEqual([{ status: "exported", bookId: "b", title: "Beta" }]);
  await expect(tool.execute("other", { bookIds: ["a"] })).rejects.toMatchObject({ code: "memory/forbidden" });
});

test("an aborted request never reaches the dialog", async () => {
  const { deps } = seed();
  let exports = 0;
  deps.library.exportBookFiles = async () => {
    exports += 1;
    return { cancelled: false, results: [] };
  };
  const abort = new AbortController();
  abort.abort();
  await expect(
    buildExportBookFilesTool(global, deps).execute("abort", { bookIds: ["a"] }, abort.signal),
  ).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(exports).toBe(0);
});
