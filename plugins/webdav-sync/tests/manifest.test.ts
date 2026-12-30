import { describe, expect, test } from "bun:test";
import manifest from "../manifest.json";

/** The app's translation tags; English is each bundle's `default`. */
const TRANSLATION_LOCALES = ["zh-Hans", "zh-Hant", "ja", "ru", "fr", "de", "es", "ko", "pt-BR", "it", "tr"] as const;

/** Keys whose values the host renders to the user. */
const COPY_KEYS = new Set(["label", "helperText", "placeholder", "description"]);

/**
 * Plain strings allowed in user-visible manifest copy: placeholders that are
 * an example URL and the product name, the same in every language.
 */
const PLAIN_ALLOWED = new Set(["https://dav.example.com/dav", "ReadAware"]);

type Copy = { path: string; value: unknown };

/** Every user-visible copy value under `settings`, with its JSON path. */
function settingsCopy(node: unknown, path: string, out: Copy[] = []): Copy[] {
  if (Array.isArray(node)) {
    node.forEach((item, index) => settingsCopy(item, `${path}[${index}]`, out));
  } else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (COPY_KEYS.has(key)) out.push({ path: `${path}.${key}`, value });
      else settingsCopy(value, `${path}.${key}`, out);
    }
  }
  return out;
}

describe("webdav-sync manifest localization", () => {
  test("every localized settings bundle covers all app languages", () => {
    const copy = settingsCopy(manifest.settings, "settings");
    expect(copy.length).toBeGreaterThan(0);
    for (const { path, value } of copy) {
      if (typeof value === "string") {
        if (!PLAIN_ALLOWED.has(value)) throw new Error(`${path} is plain, untranslated copy: "${value}"`);
        continue;
      }
      const bundle = value as { default?: unknown; translations?: Record<string, unknown> };
      expect(typeof bundle.default).toBe("string");
      for (const locale of TRANSLATION_LOCALES) {
        const text = bundle.translations?.[locale];
        if (typeof text !== "string" || !text.trim()) throw new Error(`${path} lacks a "${locale}" translation`);
      }
    }
  });

  test("the translations map names and describes the plugin in every app language", () => {
    expect(Object.keys(manifest.translations).sort()).toEqual([...TRANSLATION_LOCALES].sort());
    for (const locale of TRANSLATION_LOCALES) {
      const entry = manifest.translations[locale];
      expect(entry.name.trim()).not.toBe("");
      expect(entry.description.trim()).not.toBe("");
    }
  });
});
