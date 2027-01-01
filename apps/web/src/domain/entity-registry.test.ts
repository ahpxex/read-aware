import { afterEach, beforeEach, expect, test } from "bun:test";
import type { EntityPage } from "@read-aware/core";
import { deferred } from "@tests/helpers/deferred";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { queryEntities } from "./entity-registry";

const revision = `entities1:${"a".repeat(64)}`;
const page: EntityPage = {
  kind: "identities",
  canonicalId: null,
  canonicalDefinition: null,
  items: [],
  offset: 0,
  nextOffset: null,
  total: 0,
  revision,
};
let native: NativeShell;
beforeEach(() => {
  native = installNativeShell().answer("entity_query", page);
});
afterEach(() => native.restore());

test("all entity query modes normalize before IPC and preserve the native page", async () => {
  expect(await queryEntities()).toEqual(page);
  expect(native.callsTo("entity_query")).toEqual([{ query: { kind: "identities", offset: 0, limit: 25 } }]);
  for (const kind of ["members", "aliases"] as const) {
    await queryEntities({ kind, entityId: "member", offset: 25, expectedRevision: revision });
    expect(native.callsTo("entity_query").at(-1)).toMatchObject({
      query: { kind, entityId: "member", offset: 25, expectedRevision: revision },
    });
  }
});

test("an invalid query and an already cancelled one reach no native code", async () => {
  await expect(queryEntities({ kind: "identities", limit: 101 })).rejects.toMatchObject({
    code: "memory/invalid-query",
  });
  await expect(queryEntities({ kind: "members", entityId: "one", offset: 1 })).rejects.toMatchObject({
    code: "memory/invalid-query",
  });
  await expect(queryEntities(undefined, AbortSignal.abort())).rejects.toBeDefined();
  expect(native.calls).toHaveLength(0);
});

test("reads capture the query, propagate native errors and reject late cancelled pages", async () => {
  const entered = deferred(),
    gate = deferred(),
    controller = new AbortController();
  native.answer("entity_query", async () => {
    entered.resolve();
    await gate.promise;
    return page;
  });
  const query = { kind: "identities" as const, search: "Original" };
  const pending = queryEntities(query, controller.signal);
  query.search = "Changed";
  await entered.promise;
  controller.abort();
  gate.resolve();
  await expect(pending).rejects.toBeDefined();
  expect(native.callsTo("entity_query")[0]).toMatchObject({ query: { search: "Original" } });
  native.fail("entity_query", "db/locked", "not an empty registry");
  await expect(queryEntities()).rejects.toMatchObject({ code: "db/locked" });
});
