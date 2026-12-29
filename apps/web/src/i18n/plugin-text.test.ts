import { describe, expect, test } from "bun:test";
import {
  contributionOrigin,
  defaultPluginText,
  pluginDescriptionText,
  pluginNameText,
  pluginTextIn,
  pluginTextVariants,
  resolvePluginText,
  scheduleLabelText,
} from "./plugin-text";

const copy = {
  default: "Default",
  translations: { en: "English", fr: "Français", "zh-Hans": "简体中文" },
};

describe("plugin localized text", () => {
  test("resolves exact and case-insensitive locale tags", () => {
    expect(resolvePluginText(copy, "zh-Hans")).toBe("简体中文");
    expect(resolvePluginText(copy, "ZH-HANS")).toBe("简体中文");
  });

  test("falls back from a regional tag to its base language", () => {
    expect(resolvePluginText(copy, "fr-CA")).toBe("Français");
  });

  test("uses the declared default when no translation matches", () => {
    expect(resolvePluginText(copy, "de")).toBe("Default");
    expect(resolvePluginText(copy)).toBe("Default");
  });
});

test("a contribution names its plugin only where its own title does not", () => {
  const pluginName = "Dictionary";
  expect(contributionOrigin({ title: "Dictionary", pluginName })).toBeUndefined();
  expect(contributionOrigin({ title: "dictionary: saved words", pluginName })).toBeUndefined();
  expect(contributionOrigin({ title: "Saved words", pluginName })).toBe("Dictionary");
});

describe("manifest display strings", () => {
  const manifest = {
    name: "Dictionary",
    description: "Look up words.",
    translations: {
      "zh-Hans": { name: "词典", schedules: { refresh: "刷新词库" } },
      ja: { name: "辞書", description: "単語を調べる。" },
    },
  };

  test("name and description resolve per locale and fall back field by field", () => {
    const name = pluginNameText(manifest);
    const description = pluginDescriptionText(manifest);
    expect(pluginTextIn(name, "zh-Hans")).toBe("词典");
    expect(pluginTextIn(name, "ja")).toBe("辞書");
    expect(pluginTextIn(name, "de")).toBe("Dictionary");
    // zh-Hans overrides only the name; its description is the default.
    expect(pluginTextIn(description!, "zh-Hans")).toBe("Look up words.");
    expect(pluginTextIn(description!, "ja")).toBe("単語を調べる。");
  });

  test("a manifest without translations keeps plain strings", () => {
    expect(pluginNameText({ name: "Plain" })).toBe("Plain");
    expect(pluginDescriptionText({ description: undefined })).toBeUndefined();
  });

  test("schedule labels resolve by schedule id", () => {
    const label = scheduleLabelText(manifest, { id: "refresh", label: "Refresh" });
    expect(pluginTextIn(label, "zh-Hans")).toBe("刷新词库");
    expect(pluginTextIn(label, "ja")).toBe("Refresh");
  });

  test("model-facing text keeps the default; search sees every rendering", () => {
    const name = pluginNameText(manifest);
    expect(defaultPluginText(name)).toBe("Dictionary");
    expect(pluginTextVariants(name)).toEqual(["Dictionary", "词典", "辞書"]);
    expect(pluginTextVariants(undefined)).toEqual([]);
  });
});
