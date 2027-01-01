import { expect, test } from "bun:test";
import { createInMemoryDeps } from "../testing/fixtures";
import type { ThreadScope } from "../thread-scope";
import { buildPrepareBookTextTool } from "./prepare-book-text-tool";

test("both scopes start the text of the book meant, and get its state back instead of a task to manage", async () => {
  for (const scope of [
    { kind: "book", bookId: "book" },
    { kind: "global", threadId: "global" },
  ] satisfies ThreadScope[]) {
    const { deps } = createInMemoryDeps({ chapters: { book: [{ text: "Fixture text" }] } });
    const tool = buildPrepareBookTextTool(scope, deps)[0]!;
    const result = await tool.execute("test", { bookId: scope.kind === "book" ? "current" : "book", rebuild: true });
    expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual({
      bookId: "book",
      status: "completed",
      mode: "rebuild",
    });
    if (scope.kind === "global") await expect(tool.execute("test", {})).rejects.toThrow("bookId is required");
  }
});

test("alternate hosts lacking task preparation do not advertise a fake tool", () => {
  const { deps } = createInMemoryDeps();
  delete deps.bookText.preparation;
  expect(buildPrepareBookTextTool({ kind: "book", bookId: "book" }, deps)).toEqual([]);
});
