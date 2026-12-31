import { expect, test } from "bun:test";
import manifest from "../manifest.json";
import { localized, STRING_TABLE, TRANSLATED_LOCALES, tr } from "../src/strings";

test("every string has a non-empty translation for each app language", () => {
  for (const [key, bundle] of Object.entries(STRING_TABLE)) {
    expect(bundle.default.trim(), key).not.toBe("");
    for (const locale of TRANSLATED_LOCALES) {
      const value = (bundle as Record<string, string>)[locale];
      expect(typeof value === "string" && value.trim() !== "", `${key} ${locale}`).toBe(true);
    }
    expect(
      Object.keys(bundle)
        .filter((tag) => tag !== "default")
        .sort(),
      key,
    ).toEqual([...TRANSLATED_LOCALES].sort());
  }
});

test("translations keep every placeholder of the English default", () => {
  for (const [key, bundle] of Object.entries(STRING_TABLE)) {
    const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();
    for (const locale of TRANSLATED_LOCALES)
      expect(placeholders((bundle as Record<string, string>)[locale]!), `${key} ${locale}`).toEqual(
        placeholders(bundle.default),
      );
  }
});

test("the manifest names and describes the plugin in each app language", () => {
  const translations = manifest.translations as Record<string, { name: string; description: string }>;
  expect(Object.keys(translations).sort()).toEqual([...TRANSLATED_LOCALES].sort());
  for (const locale of TRANSLATED_LOCALES) {
    expect(translations[locale]!.name.trim(), locale).toBe("Z-Library");
    expect(translations[locale]!.description.trim(), locale).not.toBe("");
  }
});

test("runtime copy resolves through exact, base and fallback tags", () => {
  expect(Object.keys(localized("commandSearch").translations).sort()).toEqual([...TRANSLATED_LOCALES].sort());
  expect(tr("zh-TW", "searchSubmit")).toBe(STRING_TABLE.searchSubmit["zh-Hant"]);
  expect(tr("pt", "searchSubmit")).toBe(STRING_TABLE.searchSubmit["pt-BR"]);
  expect(tr("fr-CA", "resultsTitle", { query: "Dune" })).toContain("Dune");
  expect(tr("unknown", "searchSubmit")).toBe(STRING_TABLE.searchSubmit.default);
});
