import { expect, test } from "bun:test";
import manifest from "../manifest.json";
import { localized, STRINGS, tr } from "../src/strings";

/** The app's translation tags; `en` is each bundle's `default`. */
const LOCALES = ["zh-Hans", "zh-Hant", "ja", "ru", "fr", "de", "es", "ko", "pt-BR", "it", "tr"];

test("every string has a non-empty translation for each app language", () => {
  for (const [key, bundle] of Object.entries(STRINGS)) {
    expect(bundle.default.trim(), key).not.toBe("");
    for (const locale of LOCALES) {
      const value = (bundle as Record<string, string>)[locale];
      expect(typeof value === "string" && value.trim() !== "", `${key} ${locale}`).toBe(true);
    }
  }
});

test("translations keep every placeholder of the English default", () => {
  for (const [key, bundle] of Object.entries(STRINGS)) {
    const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();
    for (const locale of LOCALES)
      expect(placeholders((bundle as Record<string, string>)[locale]!), `${key} ${locale}`).toEqual(
        placeholders(bundle.default),
      );
  }
});

test("the manifest names and describes the plugin in each app language", () => {
  const translations = manifest.translations as Record<string, { name: string; description: string }>;
  expect(Object.keys(translations).sort()).toEqual([...LOCALES].sort());
  for (const locale of LOCALES) {
    expect(translations[locale]!.name.trim(), locale).not.toBe("");
    expect(translations[locale]!.description.trim(), locale).not.toBe("");
  }
});

test("the command title is a full bundle and runtime copy resolves beyond Chinese", () => {
  expect(Object.keys(localized("command").translations).sort()).toEqual([...LOCALES].sort());
  expect(tr("ja", "stop")).toBe("中止");
  expect(tr("ru-RU", "progress", { handled: 1, total: 21 })).toBe("Книги: 1 из 21");
  expect(tr("zh-TW", "stop")).toBe(STRINGS.stop["zh-Hant"]);
});
