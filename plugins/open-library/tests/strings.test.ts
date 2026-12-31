import { describe, expect, test } from "bun:test";
import type { PluginContext, PluginMetadataProvider } from "@read-aware/plugin-types";
import manifest from "../manifest.json";
import plugin from "../src/index";
import { STRING_TABLE, TRANSLATED_LOCALES } from "../src/strings";

describe("Open Library copy", () => {
  test("every string carries all seven translations", () => {
    for (const [key, bundle] of Object.entries(STRING_TABLE)) {
      expect(bundle.default, key).toBeTruthy();
      for (const locale of TRANSLATED_LOCALES) expect(bundle[locale]?.trim(), `${key} ${locale}`).toBeTruthy();
      expect(
        Object.keys(bundle)
          .filter((tag) => tag !== "default")
          .sort(),
        key,
      ).toEqual([...TRANSLATED_LOCALES].sort());
    }
  });

  test("the manifest keeps its name and describes the plugin in every app language", () => {
    expect(Object.keys(manifest.translations).sort()).toEqual([...TRANSLATED_LOCALES].sort());
    for (const locale of TRANSLATED_LOCALES) {
      const translation = manifest.translations[locale];
      expect(translation.name, locale).toBe("Open Library");
      expect(translation.description.trim(), locale).toBeTruthy();
    }
  });

  test("field labels register as bundles the host resolves per language", async () => {
    let provider: PluginMetadataProvider | null = null;
    const ctx = {
      locale: "en",
      contributions: {
        contextActions: { register: () => ({ dispose() {} }) },
        metadataProviders: {
          register(registered: PluginMetadataProvider) {
            provider = registered;
            return { dispose() {} };
          },
        },
      },
      services: { network: { fetch: async () => new Response(null, { status: 404 }) } },
    } as unknown as PluginContext;
    await plugin.activate(ctx);
    const fields = (provider as PluginMetadataProvider | null)?.fields ?? [];
    expect(fields.map((field) => field.key)).toEqual(["rating", "ratingCount", "pages", "firstPublished", "url"]);
    const pages = fields.find((field) => field.key === "pages")?.label;
    expect(pages).toEqual(expect.objectContaining({ default: "Pages" }));
    expect(typeof pages === "object" && pages.translations).toMatchObject({ "zh-Hans": "页数", ja: "ページ数" });
  });
});
