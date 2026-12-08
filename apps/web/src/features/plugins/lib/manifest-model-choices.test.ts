import { describe, expect, test } from "bun:test";
import { modelChoiceLabel } from "../../../i18n/plugin-text";
import { validateManifest } from "./manifest";

const base = {
  id: "demo",
  name: "Demo",
  version: "1.0.0",
  schemaVersion: 1,
  requires: { services: { llm: "^1.8.0" } },
  permissions: ["service:llm"],
  modelChoices: [{ id: "lookup", role: "fast", label: " Lookup model " }],
};

describe("manifest.modelChoices", () => {
  test("keeps each declared choice and its translated labels", () => {
    const manifest = validateManifest({
      ...base,
      modelChoices: [...base.modelChoices, { id: "summary", role: "smart", label: "Summary model", extra: true }],
      translations: { "zh-Hans": { modelChoices: { lookup: "查词模型" } } },
    });
    expect(manifest.modelChoices).toEqual([
      { id: "lookup", role: "fast", label: "Lookup model" },
      { id: "summary", role: "smart", label: "Summary model" },
    ]);
    expect(manifest.translations).toEqual({ "zh-Hans": { modelChoices: { lookup: "查词模型" } } });
    expect(modelChoiceLabel(manifest, manifest.modelChoices![1]!)).toBe("Summary model");
  });

  test.each([
    ["without the llm permission", { permissions: [] }],
    ["on a range that admits hosts before 1.8", { requires: { services: { llm: "^1.7.0" } } }],
    ["without an llm range", { requires: {} }],
    ["with an unknown role", { modelChoices: [{ id: "lookup", role: "best", label: "x" }] }],
    ["with a malformed id", { modelChoices: [{ id: "Lookup", role: "fast", label: "x" }] }],
    ["with an empty label", { modelChoices: [{ id: "lookup", role: "fast", label: " " }] }],
    [
      "with a duplicate id",
      {
        modelChoices: [
          { id: "lookup", role: "fast", label: "a" },
          { id: "lookup", role: "smart", label: "b" },
        ],
      },
    ],
    ["that is not an array", { modelChoices: { id: "lookup" } }],
  ])("rejects a declaration %s", (_case, patch) => {
    expect(() => validateManifest({ ...base, ...patch })).toThrow(/modelChoices/);
  });

  test("translations may only name declared choices", () => {
    expect(() => validateManifest({ ...base, translations: { ja: { modelChoices: { other: "他" } } } })).toThrow(
      /undeclared model choice "other"/,
    );
  });
});
