import { expect, test } from "bun:test";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildExportDataTool } from "./export-data-tool";
import { buildAgentTools } from "./registry";

test("export_data takes the book files along unless told not to, and reports what the host saved", async () => {
  const { deps, stores } = createInMemoryDeps();
  const options: unknown[] = [];
  const saved = { cancelled: false, fileName: "ReadAware.zip", size: 10, counts: { books: 1 }, missingBookFiles: 0 };
  deps.exportData = async (input) => {
    options.push(input);
    return saved as never;
  };
  const tool = buildExportDataTool(deps);
  const result = await tool.execute("export", {});
  await tool.execute("export", { bookFiles: false });
  expect(options).toEqual([{ bookFiles: true }, { bookFiles: false }]);
  expect(result.content[0]).toMatchObject({ text: JSON.stringify(saved) });
  // The save dialog is the consent: no second card in the chat.
  expect(stores.interactions).toHaveLength(0);
});

test("a book conversation does not offer the whole app's data", () => {
  const { deps } = createInMemoryDeps();
  const names = buildAgentTools({ kind: "book", bookId: "book" }, deps).map((tool) => tool.name);
  expect(names).not.toContain("export_data");
});
