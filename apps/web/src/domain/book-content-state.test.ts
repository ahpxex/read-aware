import { expect, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { type BookFormat } from "@read-aware/core";
import { getBookContentState } from "./book-content-state";
import { localKV, flushLocalKV } from "../platform/local-store";
import { bindVirtualBook } from "../features/plugins/lib/virtual-books";
import { buildPluginContext } from "../features/plugins/runtime/plugin-context";
import { createLibraryPort } from "../features/ai/agent/ports/library-port";
import { readingRuntime } from "./reading-runtime";

test("source queries report local metadata, provider changes and invalidation without loading content or disclosing reading", async () => {
  const bookId = "content-state",
    key = "read-aware-virtual-books";
  let format: BookFormat = "virtual",
    exists = true,
    local = true;
  const row = () => libraryBookRow(bookId, { title: "Book", format, fileLocal: false });
  const native = installNativeShell().answer("set_kv", null).answer("delete_kv", null);
  // A promoted plugin resumes its saved jobs; these plugins have none.;
  const answerReads = () =>
    native
      .answer("library_get_book", () => (exists ? row() : null))
      .answer("library_load", () => (exists ? [row()] : []))
      .answer("get_blob_info", () => (local ? { sha256: "hash", byteSize: 20, mimeType: "private" } : null));
  answerReads();
  const saved = localKV.getItem(key);
  const owner = buildPluginContext(
    {
      id: "content-owner",
      name: "Owner",
      version: "1",
      schemaVersion: 1,
      requires: {},
      permissions: ["library:write"],
    },
    "0.5.4",
    [],
  );
  const reader = buildPluginContext(
    {
      id: "content-reader",
      name: "Reader",
      version: "1",
      schemaVersion: 1,
      requires: {},
      permissions: ["library:read"],
    },
    "0.5.4",
    [],
  );
  const ungranted = buildPluginContext(
    { id: "content-none", name: "None", version: "1", schemaVersion: 1, requires: {} },
    "0.5.4",
    [],
  );
  try {
    owner.lifecycle.promote();
    reader.lifecycle.promote();
    let loads = 0;
    const register = () =>
      owner.context.contributions.contentProviders.register({
        id: "feed",
        load: async () => {
          loads++;
          throw Error("Must not load");
        },
      });
    let provider = register();
    bindVirtualBook(bookId, { pluginId: "content-owner", providerId: "feed", key: "private-feed-key" });
    await flushLocalKV();
    const query = () => reader.context.domains.library!.queries.books.getContentState(bookId);
    const first = await query();
    expect(first).toMatchObject({
      bookId,
      source: "virtual",
      availability: "provider-registered",
      contentVersion: null,
    });
    expect(Object.keys(first).sort()).toEqual(["availability", "bookId", "contentVersion", "source", "sourceRevision"]);
    expect(JSON.stringify(first)).not.toContain("private-feed-key");
    expect(reader.context.domains.reading).toBeUndefined();
    expect(ungranted.context.domains.library).toBeUndefined();
    expect(await createLibraryPort().getContentState(bookId)).toEqual(first);
    const session = readingRuntime.begin(bookId),
      location = { bookId, contentVersion: "old-content", fraction: 0 };
    readingRuntime.attach(
      session,
      { sourceRevision: first.sourceRevision, navigate: async () => location, step: async () => location },
      location,
    );
    await owner.context.domains.library!.commands!.books.invalidateVirtualBook({
      providerId: "feed",
      key: "private-feed-key",
    });
    const invalidated = await query();
    expect(invalidated.sourceRevision).not.toBe(first.sourceRevision);
    expect(readingRuntime.snapshot().sourceRevision).toBe(first.sourceRevision);
    provider.dispose();
    expect((await query()).availability).toBe("provider-unavailable");
    provider = register();
    const replaced = await query();
    expect(replaced.sourceRevision).not.toBe(invalidated.sourceRevision);
    bindVirtualBook(bookId, { pluginId: "content-owner", providerId: "feed", key: "another-private-key" });
    await flushLocalKV();
    expect((await query()).sourceRevision).not.toBe(replaced.sourceRevision);
    expect(loads).toBe(0);
    readingRuntime.fail(session, Error("failed"));
    expect(readingRuntime.snapshot().sourceRevision).toBeNull();
    format = "epub";
    expect(await query()).toEqual({
      bookId,
      source: "file",
      availability: "local",
      sourceRevision: "sha256:hash",
      contentVersion: "sha256:hash",
    });
    local = false;
    expect((await query()).availability).toBe("missing");
    for (const command of ["library_get_book", "library_load", "get_blob_info"])
      native.fail(command, "db/locked", "private storage failure");
    await expect(query()).rejects.toMatchObject({ code: "db/locked" });
    answerReads();
    exists = false;
    await expect(query()).rejects.toMatchObject({ code: "library/book-not-found" });
    reader.lifecycle.stop();
    expect(query).toThrow();
    await expect(getBookContentState("")).rejects.toMatchObject({ code: "ui/invalid-target" });
  } finally {
    answerReads();
    owner.lifecycle.stop();
    reader.lifecycle.stop();
    ungranted.lifecycle.stop();
    readingRuntime.closed();
    if (saved === null) localKV.removeItem(key);
    else localKV.setItem(key, saved);
    await flushLocalKV();
    native.restore();
  }
});
