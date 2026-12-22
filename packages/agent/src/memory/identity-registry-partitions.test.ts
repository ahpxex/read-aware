import { describe, expect, test } from "bun:test";
import type { EntityPage, EntityQuery, IdentityConsolidationSnapshot } from "@read-aware/core";
import { createEntityRegistryFixture } from "../testing/entity-registry";
import { identityBytes } from "./identity-input";
import {
  nextRegistryPartition,
  selectedIdentityClasses,
  type RegistryCursor,
  type RegistryPartition,
} from "./identity-registry-partitions";

const NO_BUDGET = Number.MAX_SAFE_INTEGER;
const start: RegistryCursor = { identityOffset: 0, kind: "members", offset: 0 };
const bytes = (partition: RegistryPartition) => identityBytes(JSON.stringify(partition));

async function registryOf(identities: { id: string; aliases?: string[] }[], merges: [string, string][] = []) {
  const registry = createEntityRegistryFixture();
  const revision = async () => (await registry.query()).revision;
  for (const { id, aliases } of identities)
    await registry.decide({
      op: "resolve",
      entityId: id,
      kind: "person",
      canonicalName: `Name of ${id}`,
      aliases,
      expectedRevision: await revision(),
    });
  for (const [keepId, mergedId] of merges)
    await registry.decide({ op: "merge", keepId, mergedId, expectedRevision: await revision() });
  return { registry, snapshot: { entitiesRevision: await revision() } as IdentityConsolidationSnapshot };
}

/** The registry with each page it answers changed on the way out. */
const altered = (
  registry: Awaited<ReturnType<typeof registryOf>>["registry"],
  change: (page: EntityPage, query: EntityQuery | undefined) => EntityPage,
) => ({
  ...registry,
  query: async (input?: EntityQuery, signal?: AbortSignal) => change(await registry.query(input, signal), input),
});

async function everyPartition(
  { registry, snapshot }: Awaited<ReturnType<typeof registryOf>>,
  maxBytes: number,
): Promise<RegistryPartition[]> {
  const partitions: RegistryPartition[] = [];
  let cursor = start;
  for (let step = 0; step < 100; step++) {
    const next = await nextRegistryPartition(snapshot, registry, cursor, maxBytes);
    if (!next) return partitions;
    partitions.push(next.partition);
    cursor = next.cursor;
  }
  throw new Error("The scan does not end");
}

describe("the byte budget of one partition", () => {
  test("takes items up to and including the last byte, and the rest come next", async () => {
    const source = await registryOf([{ id: "a", aliases: ["first alias", "other alias"] }]);
    const [, whole] = await everyPartition(source, NO_BUDGET);
    expect(whole!.items).toHaveLength(3);

    const exact = await nextRegistryPartition(
      source.snapshot,
      source.registry,
      { ...start, kind: "aliases" },
      bytes(whole!),
    );
    expect(exact!.partition.items).toEqual(whole!.items);
    expect(exact!.cursor).toEqual({ identityOffset: 1, kind: "members", offset: 0 });

    const short = await nextRegistryPartition(
      source.snapshot,
      source.registry,
      { ...start, kind: "aliases" },
      bytes(whole!) - 1,
    );
    expect(short!.partition.items).toEqual(whole!.items.slice(0, 2));
    expect(short!.cursor).toEqual({ identityOffset: 0, kind: "aliases", offset: 2 });
    const rest = await nextRegistryPartition(source.snapshot, source.registry, short!.cursor, bytes(whole!) - 1);
    expect(rest!.partition).toMatchObject({ offset: 2, items: whole!.items.slice(2) });
  });

  test("a row that does not fit by itself is refused, not skipped", async () => {
    const source = await registryOf([{ id: "a" }]);
    const [members] = await everyPartition(source, NO_BUDGET);
    await expect(
      nextRegistryPartition(source.snapshot, source.registry, start, bytes(members!) - 1),
    ).rejects.toMatchObject({ code: "memory/invalid-input" });
    // The root alone, with no room for a single item.
    const empty = bytes({ ...members!, items: [] });
    for (const budget of [empty, empty - 1])
      await expect(nextRegistryPartition(source.snapshot, source.registry, start, budget)).rejects.toMatchObject({
        code: "memory/invalid-input",
      });
  });

  test("an identity with nothing listed under it is an empty partition, not an error", async () => {
    const { registry, snapshot } = await registryOf([{ id: "a" }]);
    const bare = altered(registry, (page) =>
      page.kind === "aliases" ? { ...page, items: [], total: 0, nextOffset: null } : page,
    );
    const cursor: RegistryCursor = { ...start, kind: "aliases" };
    const next = await nextRegistryPartition(snapshot, bare, cursor, NO_BUDGET);
    expect(next!.partition.items).toEqual([]);
    expect(next!.cursor).toEqual({ identityOffset: 1, kind: "members", offset: 0 });
    const exact = bytes(next!.partition);
    expect((await nextRegistryPartition(snapshot, bare, cursor, exact))!.partition.items).toEqual([]);
    await expect(nextRegistryPartition(snapshot, bare, cursor, exact - 1)).rejects.toMatchObject({
      code: "memory/invalid-input",
    });
  });
});

test("a scan visits the members and then the aliases of every root", async () => {
  const source = await registryOf([{ id: "a" }, { id: "b" }, { id: "c" }], [["a", "c"]]);
  const seen = (await everyPartition(source, NO_BUDGET)).map(
    (partition) =>
      `${partition.root.id} ${partition.kind}: ${partition.items.map((item) => ("alias" in item ? item.alias : item.id)).join(", ")}`,
  );
  expect(seen).toEqual(["a members: a, c", "a aliases: Name of a, Name of c", "b members: b", "b aliases: Name of b"]);
});

describe("a page that is not the one asked for is a conflict", () => {
  const cases: [string, (page: EntityPage) => EntityPage][] = [
    ["another revision", (page) => ({ ...page, revision: `entities1:${"f".repeat(64)}` })],
    ["another offset", (page) => ({ ...page, offset: page.offset + 1 })],
    ["a total below the offset", (page) => ({ ...page, items: [], total: -1 }) as EntityPage],
    ["a fractional total", (page) => ({ ...page, total: page.total + 0.5 })],
    ["more items than the total", (page) => ({ ...page, total: page.total - 1 })],
    ["a last page that stops early", (page) => ({ ...page, total: page.total + 1 })],
    ["a next page that skips rows", (page) => ({ ...page, total: page.total + 9, nextOffset: page.total + 1 })],
    ["a next page that repeats this one", (page) => ({ ...page, items: [], total: 9, nextOffset: 0 }) as EntityPage],
  ];
  for (const kind of ["identities", "members"] as const)
    for (const [name, change] of cases)
      test(`${kind}: ${name}`, async () => {
        const { registry, snapshot } = await registryOf([{ id: "a" }]);
        const changed = altered(registry, (page) => (page.kind === kind ? change(page) : page));
        await expect(nextRegistryPartition(snapshot, changed, start, NO_BUDGET)).rejects.toMatchObject({
          code: "memory/conflict",
        });
      });

  test("the members of another identity, or another kind of row", async () => {
    const { registry, snapshot } = await registryOf([{ id: "a" }]);
    for (const patch of [{ canonicalId: "b" }, { kind: "identities" }]) {
      const changed = altered(registry, (page) =>
        page.kind === "members" ? ({ ...page, ...patch } as EntityPage) : page,
      );
      await expect(nextRegistryPartition(snapshot, changed, start, NO_BUDGET)).rejects.toMatchObject({
        code: "memory/conflict",
      });
    }
  });
});

describe("a row the registry could not have written is refused", () => {
  const id = (length: number) => "i".repeat(length);
  const named = (kind: unknown, canonicalName: unknown) => ({ id: "a", definition: { kind, canonicalName } });
  const reading = async (kind: "members" | "aliases", item: unknown) => {
    const { registry, snapshot } = await registryOf([{ id: "a" }]);
    const changed = altered(registry, (page) =>
      page.kind === kind ? ({ ...page, items: [item], total: 1, nextOffset: null } as EntityPage) : page,
    );
    return nextRegistryPartition(snapshot, changed, { ...start, kind }, NO_BUDGET);
  };

  test("an identity: its id to 256 characters, its kind to 64, its name to 512", async () => {
    for (const item of [{ id: id(256), definition: null }, named("k".repeat(64), "n".repeat(512))])
      expect((await reading("members", item))!.partition.items).toEqual([item as never]);
    for (const item of [
      null,
      { id: id(257), definition: null },
      { id: " ", definition: null },
      { id: 4, definition: null },
      { id: "a" },
      { id: "a", definition: "person" },
      named("k".repeat(65), "n"),
      named("person", "n".repeat(513)),
      named("person", ""),
      named(null, "n"),
    ])
      await expect(reading("members", item), JSON.stringify(item)?.slice(0, 80)).rejects.toThrow();
  });

  test("an alias: its identity to 256 characters, itself to 512", async () => {
    const alias = { entityId: id(256), alias: "n".repeat(512) };
    expect((await reading("aliases", alias))!.partition.items).toEqual([alias]);
    for (const item of [
      { entityId: id(257), alias: "n" },
      { entityId: "a", alias: "n".repeat(513) },
      { entityId: "", alias: "n" },
      { entityId: "a", alias: 4 },
    ])
      await expect(reading("aliases", item)).rejects.toMatchObject({ code: "memory/invalid-input" });
  });
});

describe("the classes the model selected", () => {
  test("are rebuilt from the registry, one per root, each member once", async () => {
    const { registry, snapshot } = await registryOf([{ id: "a" }, { id: "b" }, { id: "c" }], [["a", "c"]]);
    const refs = [
      { entityId: "c", canonicalId: "a" },
      { entityId: "a", canonicalId: "a" },
      { entityId: "c", canonicalId: "a" },
      { entityId: "b", canonicalId: "b" },
    ];
    const named = (id: string) => ({ id, definition: { kind: "person", canonicalName: `Name of ${id}` } });
    expect(await selectedIdentityClasses(snapshot, registry, refs)).toEqual([
      { ...named("a"), members: [named("c"), named("a")], aliases: [] },
      { ...named("b"), members: [named("b")], aliases: [] },
    ]);
  });

  test("a member that has since moved to another root is a conflict", async () => {
    const { registry, snapshot } = await registryOf([{ id: "a" }, { id: "b" }]);
    await expect(
      selectedIdentityClasses(snapshot, registry, [{ entityId: "b", canonicalId: "a" }]),
    ).rejects.toMatchObject({ code: "memory/conflict" });
  });
});
