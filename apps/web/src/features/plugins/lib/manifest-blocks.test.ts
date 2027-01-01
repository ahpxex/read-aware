import { expect, test } from "bun:test";
import { PluginManifestError, validateManifest } from "./manifest";

const manifest = (blocks: unknown, requires: unknown = { contributions: { blocks: "^1.0.0" } }) =>
  validateManifest({ id: "shelves", name: "Shelves", version: "1.0.0", schemaVersion: 1, requires, blocks });
const filters = {
  id: "filters",
  title: { default: "Filters", "zh-Hans": "筛选" },
  places: ["shelf.wall:start" as const, "page" as const],
};

test("a manifest says which blocks the plugin has and where they can stand", () => {
  expect(manifest([{ ...filters, icon: "funnel", view: "ignored" }]).blocks).toEqual([{ ...filters, icon: "funnel" }]);
  expect(manifest(undefined).blocks).toBeUndefined();
});

test("a block that could not be told from another, or has nowhere to stand, is refused", () => {
  for (const blocks of [
    "filters",
    [null],
    [{ ...filters, id: "Filters" }],
    [{ ...filters, id: "a:b" }],
    [filters, filters],
    [{ ...filters, title: "" }],
    [{ ...filters, icon: 3 }],
    [{ ...filters, places: [] }],
    [{ ...filters, places: ["shelf.wall:middle"] }],
    [{ ...filters, places: ["page", "page"] }],
    Array.from({ length: 33 }, (_, index) => ({ ...filters, id: `b${index}` })),
  ])
    expect(() => manifest(blocks)).toThrow(PluginManifestError);
  expect(() => manifest([filters], {})).toThrow(PluginManifestError);
});
