import { describe, expect, test } from "bun:test";
import { localized, STRINGS, TRANSLATION_LOCALES, tr, vendorLabel } from "../src/strings";

describe("tts strings", () => {
  test("every key has a non-empty translation for every app language", () => {
    for (const [key, bundle] of Object.entries(STRINGS)) {
      expect(bundle.default.trim()).not.toBe("");
      for (const locale of TRANSLATION_LOCALES) {
        const text = (bundle as Record<string, string>)[locale];
        if (typeof text !== "string" || !text.trim()) throw new Error(`${key} lacks a "${locale}" translation`);
      }
    }
  });

  test("translations keep every placeholder of the default", () => {
    for (const [key, bundle] of Object.entries(STRINGS)) {
      const placeholders = (bundle.default.match(/\{\w+\}/g) ?? []).sort();
      for (const locale of TRANSLATION_LOCALES) {
        const text = (bundle as Record<string, string>)[locale] ?? "";
        expect({ key, locale, placeholders: (text.match(/\{\w+\}/g) ?? []).sort() }).toEqual({
          key,
          locale,
          placeholders,
        });
      }
    }
  });

  test("tr resolves exact tag, then base language, then English", () => {
    expect(tr("zh-Hant", "defaultVoice")).toBe("預設聲音");
    expect(tr("fr-CA", "defaultVoice")).toBe("Voix par défaut");
    expect(tr("pt-BR", "defaultVoice")).toBe("Default voice");
    expect(tr("en", "vendorStatus", { vendor: "OpenAI", status: 500 })).toBe("OpenAI returned 500");
  });

  test("localized builds a bundle covering every app language", () => {
    const bundle = localized((locale) => `${vendorLabel(locale, "custom")} · ${tr(locale, "descriptorLocal")}`);
    expect(bundle.default).toBe("Custom endpoint · local");
    expect(Object.keys(bundle.translations ?? {}).sort()).toEqual([...TRANSLATION_LOCALES].sort());
    expect(bundle.translations?.["zh-Hans"]).toBe("自定义端点 · 本地");
    expect(localized((locale) => vendorLabel(locale, "elevenlabs")).translations?.ja).toBe("ElevenLabs");
  });
});
