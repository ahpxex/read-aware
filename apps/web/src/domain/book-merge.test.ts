import { afterEach, expect, spyOn, test } from "bun:test";
import type { BookMergePreview, BookMergeReceipt } from "@read-aware/core";
import { installNativeShell } from "@tests/helpers/native-shell";
import * as events from "../platform/domain-events";
import * as appEvents from "../platform/app-events";
import { createActorDomainView } from "./registry";
import { listDuplicateBooks, mergeDuplicateBooks } from "./book-merge";

const restore: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of restore.splice(0).reverse()) cleanup();
});
function fixture() {
  const preview: BookMergePreview = {
    revision: `bmg1:${"a".repeat(64)}`,
    keep: { id: "a", title: "Book", author: "Author", createdAt: "1" },
    merged: [{ id: "b", title: "Duplicate", author: "Author", createdAt: "2" }],
  };
  const receipt: BookMergeReceipt = { committed: true, keepId: "a", redirects: [{ from: "b", to: "a" }] };
  const native = installNativeShell()
    .answer("library_merge_preview", preview)
    .answer("library_merge_commit", receipt)
    .answer("library_resolve_book", null);
  const mint = spyOn(events, "mintEventRows").mockResolvedValue([]);
  const broadcast = spyOn(events, "broadcastDomainEventDrafts").mockImplementation(() => {});
  const emit = spyOn(appEvents, "emitAppEvent").mockImplementation(() => {});
  for (const mock of [mint, broadcast, emit]) restore.push(() => mock.mockRestore());
  restore.unshift(() => native.restore());
  return { preview, receipt, native, mint, broadcast, emit };
}

test("duplicate queries respect read grants; merge uses the canonical preview and actor origin", async () => {
  const f = fixture();
  const read = createActorDomainView("plugin:reader", { library: "read" }).library!;
  expect(read.commands).toBeUndefined();
  expect(await read.queries.books.previewMerge("b")).toEqual(f.preview);
  expect(await read.queries.books.resolveId("missing")).toBeNull();
  const write = createActorDomainView("plugin:writer", { library: "write" }).library!;
  expect(await write.commands!.books.mergeDuplicates({ bookId: "b", expectedRevision: f.preview.revision })).toEqual(
    f.receipt,
  );
  expect(f.mint).toHaveBeenCalledWith([
    { type: "book.merged", origin: "plugin:writer", payload: { keepId: "a", mergedId: "b" } },
  ]);
  expect(f.native.callsTo("library_merge_commit")).toEqual([
    { bookId: "b", expectedRevision: f.preview.revision, events: [] },
  ]);
  expect(f.broadcast).toHaveBeenCalledTimes(1);
  expect(f.emit).toHaveBeenCalledWith("library-changed", {}, "plugin:writer");
});

test("stale previews, invalid pages and pre-dispatch cancellation cannot commit", async () => {
  const f = fixture();
  await expect(listDuplicateBooks({ limit: 51 })).rejects.toMatchObject({ code: "ui/invalid-target" });
  await expect(
    mergeDuplicateBooks({ bookId: "a", expectedRevision: f.preview.revision }, "agent", AbortSignal.abort()),
  ).rejects.toBeDefined();
  expect(f.native.calls).toEqual([]);
  await expect(
    mergeDuplicateBooks({ bookId: "a", expectedRevision: `bmg1:${"b".repeat(64)}` }, "agent"),
  ).rejects.toMatchObject({ code: "ui/superseded" });
  expect(f.mint).not.toHaveBeenCalled();
  expect(f.broadcast).not.toHaveBeenCalled();
});

test("failed native commits reject without publishing a successful mutation", async () => {
  const f = fixture();
  f.native.fail("library_merge_commit", "db/locked", "private failure");
  await expect(
    mergeDuplicateBooks({ bookId: "a", expectedRevision: f.preview.revision }, "agent"),
  ).rejects.toMatchObject({ code: "db/locked" });
  expect(f.broadcast).not.toHaveBeenCalled();
  expect(f.emit).not.toHaveBeenCalled();
});
