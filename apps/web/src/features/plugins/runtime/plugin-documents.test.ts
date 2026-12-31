import { afterEach, beforeEach, expect, test } from "bun:test";
import { onAppEvent } from "@/platform/app-events";
import { mintEventRows } from "@/platform/domain-events";
import type { PluginDocumentChange } from "@read-aware/plugin-types";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { createPluginDocuments, normalizeDocumentChanges } from "./plugin-documents";
import { PluginLifecycleController } from "./plugin-lifecycle";
import { AppError } from "@read-aware/core";
import { describeError } from "@/i18n/describe-error";
import { initI18n } from "@/i18n";
import { LOCALES } from "@/i18n/config";

const revision = "a".repeat(32);
let native: NativeShell;
beforeEach(() => {
  native = installNativeShell();
});
afterEach(() => native.restore());
const change: PluginDocumentChange = {
  kind: "put",
  collection: "words",
  id: "hello",
  expectedRevision: null,
  data: { word: "hello" },
};

test("document service failures have explicit localized copy without blind retry", async () => {
  await initI18n("en");
  for (const code of ["plugin/invalid-argument", "plugin/quota-exceeded"]) {
    const result = describeError(new AppError(code, "PRIVATE_DETAILS"));
    expect(result.retryable).toBe(false);
    expect(result.body).not.toContain("PRIVATE_DETAILS");
  }
  for (const locale of LOCALES) {
    const catalog = await Bun.file(new URL(`../../../i18n/locales/${locale}/common.json`, import.meta.url)).json();
    expect(catalog.errors.pluginInvalidArgument).toBeTruthy();
    expect(catalog.errors.pluginQuotaExceeded).toBeTruthy();
  }
});

test("document batches validate before dispatch and freeze JSON, identity and provenance", () => {
  const output = normalizeDocumentChanges([
    change,
    { kind: "check", collection: "feeds", id: "f", expectedRevision: revision },
  ]);
  expect(output).toEqual([
    {
      kind: "put",
      collection: "words",
      id: "hello",
      expectedRevision: null,
      json: '{"word":"hello"}',
      bookId: undefined,
      anchor: undefined,
    },
    { kind: "check", collection: "feeds", id: "f", expectedRevision: revision },
  ]);
  for (const changes of [
    [],
    [change, change],
    [{ ...change, expectedRevision: undefined }],
    [{ ...change, collection: "../other" }],
    [{ ...change, id: "" }],
    [{ ...change, data: 1n }],
    [{ ...change, data: () => {} }],
    [{ ...change, expectedRevision: "bad" }],
    Array.from({ length: 101 }, (_, i) => ({ ...change, id: String(i) })),
  ]) {
    expect(() => normalizeDocumentChanges(changes as PluginDocumentChange[])).toThrow();
  }
  expect(() => normalizeDocumentChanges([{ ...change, data: "x".repeat(4 * 1024 * 1024) }])).toThrow("byte budget");
  expect(() =>
    normalizeDocumentChanges(
      Array.from({ length: 3 }, (_, i) => ({ ...change, id: String(i), data: "x".repeat(3 * 1024 * 1024) })),
    ),
  ).toThrow("byte budget");
});

test("private document context projects page data, conflict and corruption without crossing namespaces", async () => {
  const lifecycle = new PluginLifecycleController([]);
  lifecycle.promote();
  const docs = createPluginDocuments("owner", lifecycle);
  native.answer("plugin_docs_page", {
    status: "ready",
    items: [{ id: "hello", json: '{"word":"hello"}', bookId: null, anchor: null, updatedAt: "now", revision }],
    nextCursor: "cursor",
  });
  try {
    expect(await docs.collection("words").page()).toEqual({
      status: "ready",
      items: [
        { id: "hello", data: { word: "hello" }, updatedAt: "now", revision, bookId: undefined, anchor: undefined },
      ],
      nextCursor: "cursor",
    });
    expect(native.calls.at(-1)).toEqual({
      command: "plugin_docs_page",
      args: {
        pluginId: "owner",
        collection: "words",
        query: { limit: 50, bookId: undefined, oldestFirst: undefined, cursor: undefined },
      },
    });
    native.answer("plugin_docs_page", { status: "stale-cursor" });
    expect(await docs.collection("words").page({ cursor: "cursor" })).toEqual({ status: "stale-cursor" });
    native.answer("plugin_docs_apply", { status: "conflict", index: 0 });
    expect(await docs.applyDocuments([change])).toEqual({ status: "conflict", index: 0 });
    expect(native.calls.at(-1)?.args).toMatchObject({
      pluginId: "owner",
      changes: [{ collection: "words", json: '{"word":"hello"}', expectedRevision: null }],
    });
    native.answer("plugin_docs_get", {
      id: "broken",
      json: "bad",
      bookId: null,
      anchor: null,
      updatedAt: "now",
      revision,
    });
    await expect(docs.collection("words").get("broken")).rejects.toMatchObject({ code: "db/error" });
    expect(() => docs.collection("words").page({ limit: 201 })).toThrow();
    expect(() => docs.collection("words").page({ cursor: "" })).toThrow();
    for (const query of ["x".repeat(1025), "中".repeat(342), "bad\nquery", 1]) {
      expect(() => docs.collection("words").page({ query } as never)).toThrow();
    }
  } finally {
    lifecycle.stop();
    await lifecycle.drainCleanups();
  }
});

test("accepted document transactions drain on retirement; activation cannot write, migration can", async () => {
  const lifecycle = new PluginLifecycleController([]);
  const docs = createPluginDocuments("owner", lifecycle);
  let finish!: (value: unknown) => void;
  native.answer(
    "plugin_docs_apply",
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  expect(() => docs.applyDocuments([change])).toThrow("activating");
  expect(native.calls).toEqual([]);
  lifecycle.beginMigration();
  const write = docs.applyDocuments([change]);
  lifecycle.stop();
  let drained = false;
  const drain = lifecycle.drainStorageWrites().then(() => {
    drained = true;
  });
  await Promise.resolve();
  expect(drained).toBe(false);
  expect(() => docs.applyDocuments([change])).toThrow("stopped");
  expect(() => docs.collection("words").page()).toThrow("stop");
  finish({ status: "applied", documents: [{ collection: "words", id: "hello", revision }] });
  expect((await write).status).toBe("applied");
  await drain;
  expect(drained).toBe(true);
});

test("document observation snapshots its validated query and preserves private namespace", async () => {
  const lifecycle = new PluginLifecycleController([]),
    docs = createPluginDocuments("owner", lifecycle);
  native.answer("plugin_docs_page", { status: "stale-cursor" });
  const events: unknown[] = [],
    filter = { bookId: "book", cursor: "seen", limit: 3, query: "École 中文" };
  try {
    for (const query of [
      { kind: "page", collection: "../other" },
      { kind: "get", collection: "words", id: "" },
      { kind: "page", collection: "words", filter: { limit: 201 } },
      { kind: "get", collection: "words", id: "word", pluginId: "other" },
    ]) {
      expect(() => docs.observeDocuments(query as never, () => {})).toThrow();
    }
    const handle = docs.observeDocuments({ kind: "page", collection: "words", filter }, (event) => {
      events.push(event);
    });
    filter.bookId = "changed";
    filter.cursor = "new";
    filter.query = "changed";
    expect(native.calls).toEqual([]);
    lifecycle.promote();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(native.callsTo("plugin_docs_page")).toEqual([
      {
        pluginId: "owner",
        collection: "words",
        query: { bookId: "book", cursor: "seen", limit: 3, oldestFirst: undefined, query: "École 中文" },
      },
    ]);
    expect(events).toEqual([
      { sequence: 1, status: "ready", result: { kind: "page", page: { status: "stale-cursor" } } },
    ]);
    handle.dispose();
  } finally {
    lifecycle.stop();
    await lifecycle.drainCleanups();
  }
});

test("a write that became an event moves the clock and asks sync to send it; the plugin never sees the stamp", async () => {
  const lifecycle = new PluginLifecycleController([]);
  lifecycle.promote();
  const docs = createPluginDocuments("owner", lifecycle);
  let sends = 0;
  const off = onAppEvent("store-events-committed", () => {
    sends += 1;
  });
  native.answer("local_device_get", { deviceId: "this-device", lastHlcWallMs: null, lastHlcCounter: null });
  // The store's clock stands ahead of this window's.
  const stamp = { wallMs: Date.now() + 60_000, counter: 3, deviceId: "this-device" };
  try {
    native.answer("plugin_docs_put", stamp).answer("plugin_docs_delete", stamp);
    expect(await docs.collection("words").put("hello", { word: "hello" })).toBeUndefined();
    expect(await docs.collection("words").delete("hello")).toBeUndefined();
    const documents = [{ collection: "words", id: "hello", revision }];
    native.answer("plugin_docs_apply", { status: "applied", documents, stamp });
    expect(await docs.applyDocuments([change])).toEqual({ status: "applied", documents });
    expect(sends).toBe(3);
    const [next] = await mintEventRows([{ type: "book.metadataEdited", payload: { bookId: "b1", title: "T" } }]);
    expect(next!.hlc).toMatchObject({ wallMs: stamp.wallMs, counter: 4 });

    // A collection that stays on this device makes no event.
    native.answer("plugin_docs_put", null);
    await docs.collection("cache").put("hello", {});
    expect(sends).toBe(3);
  } finally {
    off();
    lifecycle.stop();
    await lifecycle.drainCleanups();
  }
});
