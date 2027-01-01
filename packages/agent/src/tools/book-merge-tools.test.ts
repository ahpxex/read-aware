import { expect, test } from "bun:test";
import type { BookMergePreview, Id } from "@read-aware/core";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildBookMergeTools } from "./book-merge-tools";

function fixture() {
  const { deps } = createInMemoryDeps();
  const preview: BookMergePreview = {
    revision: `bmg1:${"a".repeat(64)}`,
    keep: { id: "a", title: "Keep", author: "Author", createdAt: "1" },
    merged: [{ id: "b", title: "Duplicate", author: "Author", createdAt: "2" }],
  };
  deps.library.previewMerge = async () => preview;
  const calls: unknown[] = [];
  deps.library.mergeDuplicates = async (input, signal) => {
    calls.push([input, signal]);
    return { committed: true, keepId: "a", redirects: [{ from: "b", to: "a" }] };
  };
  const tools = buildBookMergeTools({ kind: "global", threadId: "thread" }, deps);
  return { deps, preview, calls, merge: tools.find((tool) => tool.name === "merge_duplicate_books")! };
}

test("merge is global-only, looks the copies up itself and respects a declined approval", async () => {
  const f = fixture();
  expect(buildBookMergeTools({ kind: "book", bookId: "a" as Id }, f.deps)).toEqual([]);
  f.deps.interactions.request = async () => ({ optionId: "decline" });
  const declined = await f.merge.execute("decline", { bookId: "a" });
  expect(declined.content).toEqual([{ type: "text", text: '{"committed":false}' }]);
  expect(f.calls).toEqual([]);
  f.deps.library.previewMerge = async () => null;
  await expect(f.merge.execute("alone", { bookId: "a" })).rejects.toMatchObject({ code: "library/book-not-found" });
});

test("approval names the full group, and what was approved is what is merged", async () => {
  const f = fixture(),
    signal = new AbortController().signal;
  const input = { bookId: "a" };
  f.deps.interactions.request = async (request) => {
    expect(request).toMatchObject({ kind: "permission", action: "merge-books" });
    expect(request.kind === "permission" && request.subject).toBe("Keep\n←\nDuplicate");
    input.bookId = "unapproved";
    return { optionId: "approve" };
  };
  const result = await f.merge.execute("approved", input, signal);
  // The revision seen in the preview goes along: a group that changed meanwhile is refused by the host.
  expect(f.calls).toEqual([[{ bookId: "a", expectedRevision: f.preview.revision }, signal]]);
  expect(JSON.stringify(result)).toContain("totalRedirects");
});
