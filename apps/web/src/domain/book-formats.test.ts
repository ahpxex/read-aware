import { expect, test } from "bun:test";
import { BOOK_IMPORT_FORMATS } from "@read-aware/core";
import { formatFromName } from "../features/library/lib/import-format";
import { listBookFormats } from "./book-formats";

test("format catalog uses the import routing table, without leaking mutable catalog arrays", async () => {
  const formats = await listBookFormats();
  expect(formats).toHaveLength(15);
  for (const entry of formats) {
    for (const extension of entry.extensions)
      expect(formatFromName("book." + extension.toUpperCase())).toBe(entry.format);
    for (const mime of entry.mimeTypes) expect(formatFromName("book", mime)).toBe(entry.format);
  }
  formats[0]!.extensions.push("unsafe");
  expect(BOOK_IMPORT_FORMATS[0]!.extensions).not.toContain("unsafe");
});
