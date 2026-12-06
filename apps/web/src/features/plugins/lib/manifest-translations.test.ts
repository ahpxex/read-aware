import { describe, expect, test } from "bun:test";
import { validateManifest } from "./manifest";

const base = {
  id: "demo",
  name: "Demo",
  version: "1.0.0",
  schemaVersion: 1,
  description: "A demo plugin.",
  requires: { services: { schedules: "^2.1.0" } },
  schedules: [{ id: "refresh", label: "Refresh", everyMinutes: 60 }],
};

describe("manifest.translations", () => {
  test("a manifest without translations validates unchanged", () => {
    const manifest = validateManifest(base);
    expect(manifest.translations).toBeUndefined();
    expect(manifest.name).toBe("Demo");
  });

  test("keeps name, description and schedule-label overrides per locale", () => {
    const manifest = validateManifest({
      ...base,
      translations: {
        "zh-Hans": { name: " 演示 ", description: "演示插件。", schedules: { refresh: "刷新" } },
        ja: { name: "デモ" },
      },
    });
    expect(manifest.translations).toEqual({
      "zh-Hans": { name: "演示", description: "演示插件。", schedules: { refresh: "刷新" } },
      ja: { name: "デモ" },
    });
    // The plain fields stay the plugin's identity.
    expect(manifest.name).toBe("Demo");
  });

  test("drops keys a later host may add inside a locale entry", () => {
    const manifest = validateManifest({
      ...base,
      translations: { fr: { name: "Démo", settings: { anything: true } } },
    });
    expect(manifest.translations).toEqual({ fr: { name: "Démo" } });
  });

  test.each([
    ["a non-object map", ["zh-Hans"]],
    ["a malformed locale tag", { "not a tag": { name: "x" } }],
    ["a non-object entry", { ja: "デモ" }],
    ["an empty name", { ja: { name: "  " } }],
    ["a non-string description", { ja: { description: 3 } }],
    ["an undeclared schedule", { ja: { schedules: { other: "他" } } }],
    ["an over-long schedule label", { ja: { schedules: { refresh: "x".repeat(257) } } }],
  ])("rejects %s", (_case, translations) => {
    expect(() => validateManifest({ ...base, translations })).toThrow(/manifest\.translations/);
  });
});
