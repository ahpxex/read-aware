import { describe, expect, test } from "bun:test";
import { validateManifest } from "./manifest";

const base = {
  id: "word-list",
  name: "Word List",
  version: "1.0.0",
  schemaVersion: 1,
  requires: { services: { storage: "^2.7.0" } },
  syncedCollections: ["words", "word-tags"],
};

describe("manifest.syncedCollections", () => {
  test("names the collections that follow the reader", () => {
    expect(validateManifest(base).syncedCollections).toEqual(["words", "word-tags"]);
    expect(validateManifest({ ...base, syncedCollections: undefined }).syncedCollections).toBeUndefined();
  });

  test.each([
    ["on a range that admits hosts before 2.7", { requires: { services: { storage: "^2.6.0" } } }],
    ["without a storage range", { requires: {} }],
    ["that is not an array", { syncedCollections: "words" }],
    ["with a name no collection can have", { syncedCollections: ["Words"] }],
    ["with one of the host's own collections", { syncedCollections: ["_host_text_history"] }],
    ["with a name twice", { syncedCollections: ["words", "words"] }],
    ["with more than 16 names", { syncedCollections: Array.from({ length: 17 }, (_, index) => `c${index}`) }],
  ])("rejects a declaration %s", (_case, patch) => {
    expect(() => validateManifest({ ...base, ...patch })).toThrow(/syncedCollections/);
  });
});
