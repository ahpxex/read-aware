import { expect, test } from "bun:test";
import { HOST_CAPABILITY_CATALOG, PLUGIN_PERMISSIONS } from "@read-aware/core";
import { resolve } from "node:path";
import { installDom } from "@read-aware/ui/testing";
import { buildPluginContext } from "./plugin-context";
import type { PluginBookAccess } from "../lib/plugin-types";

/** Every function the published types declare, as `bun run docs:generate` in apps/landing lists them. */
async function declared(): Promise<string[]> {
  const file = resolve(import.meta.dir, "../../../../../landing/src/lib/plugin-api.generated.json");
  const reference = (await Bun.file(file).json()) as Record<string, { path: string }[]>;
  return Object.values(reference)
    .flat()
    .map((method) => method.path)
    .sort();
}

function functionsOf(value: unknown, path: string, into: string[] = []): string[] {
  if (typeof value === "function") into.push(path);
  else if (value && typeof value === "object")
    for (const [key, child] of Object.entries(value)) functionsOf(child, `${path}.${key}`, into);
  return into;
}

/** A plugin that was given everything, for every book or for one. */
function reachable(access: PluginBookAccess): string[] {
  const actor = buildPluginContext(
    {
      id: "everything",
      name: "Everything",
      version: "1.0.0",
      schemaVersion: 1,
      requires: Object.fromEntries(
        Object.entries(HOST_CAPABILITY_CATALOG).map(([family, entries]) => [
          family,
          Object.fromEntries(Object.entries(entries).map(([id, version]) => [id, `^${version}`])),
        ]),
      ),
      permissions: [...PLUGIN_PERMISSIONS],
    },
    "1.0.0",
    [],
    access,
  );
  try {
    const { domains, contributions, services } = actor.context;
    return functionsOf({ domains, contributions, services }, "ctx")
      .concat(functionsOf(services.storage.collection("any"), "ctx.services.storage.documents(collection)"))
      .sort();
  } finally {
    actor.lifecycle.stop();
  }
}

// The host names what it hands over function by function. Passing one of its own objects on
// would give plugins whatever that object has or gains, with nobody having decided it.
test("a plugin with every permission reaches the functions its types declare, and no others", async () => {
  const dom = installDom();
  try {
    const all = await declared();
    expect(all.length).toBeGreaterThan(200);
    expect(reachable({ mode: "all" })).toEqual(all);
    // Granted one book, it has the same functions or fewer; each then checks the book.
    expect(reachable({ mode: "book", bookId: "book-a" }).filter((path) => !all.includes(path))).toEqual([]);
  } finally {
    await dom.cleanup();
  }
});
