import { describe, expect, test } from "bun:test";
import type { PluginLocalizedText } from "@read-aware/plugin-types";
import manifest from "../manifest.json";
import { sentenceReaderCopy, sentenceReaderUnits } from "../src/copy";

const TRANSLATED_LOCALES = ["de", "es", "fr", "it", "ja", "ko", "pt-BR", "ru", "tr", "zh-Hans", "zh-Hant"];
const nonEmpty = (value: unknown) => typeof value === "string" && value.trim().length > 0;

function expectComplete(where: string, text: PluginLocalizedText | undefined) {
  expect({ where, default: nonEmpty(text?.default) }).toEqual({ where, default: true });
  expect({ where, locales: Object.keys(text?.translations ?? {}).sort() }).toEqual({
    where,
    locales: TRANSLATED_LOCALES,
  });
  for (const [locale, value] of Object.entries(text?.translations ?? {})) {
    expect({ where, locale, ok: nonEmpty(value) }).toEqual({ where, locale, ok: true });
  }
}

describe("Sentence Reader contribution metadata", () => {
  test("owns its semantic units and default-language copy", () => {
    expect(sentenceReaderUnits.map((unit) => unit.id)).toEqual(["sentence", "paragraph"]);
    expect(sentenceReaderUnits[1]?.icon).toBe("paragraph");
    expect(sentenceReaderCopy.title.default).toBe("Read by sentence or paragraph");
  });

  test("ships every app locale inside the plugin bundle", () => {
    const { shortcuts, ...copy } = sentenceReaderCopy;
    for (const [field, text] of Object.entries(copy)) expectComplete(`copy.${field}`, text);
    for (const [field, text] of Object.entries(shortcuts)) expectComplete(`copy.shortcuts.${field}`, text);
    for (const unit of sentenceReaderUnits) {
      expectComplete(`${unit.id}.label`, unit.label);
      expectComplete(`${unit.id}.previousLabel`, unit.previousLabel);
      expectComplete(`${unit.id}.nextLabel`, unit.nextLabel);
      if (unit.toggleLabel) expectComplete(`${unit.id}.toggleLabel`, unit.toggleLabel);
    }
  });

  test("the manifest translates its name, description and every setting into every locale", () => {
    const translations = (manifest as { translations?: Record<string, Record<string, unknown>> }).translations ?? {};
    expect(Object.keys(translations).sort()).toEqual(TRANSLATED_LOCALES);
    for (const [locale, entry] of Object.entries(translations)) {
      expect({ locale, name: nonEmpty(entry.name), description: nonEmpty(entry.description) }).toEqual({
        locale,
        name: true,
        description: true,
      });
    }
    for (const setting of manifest.settings) {
      expectComplete(`${setting.id}.label`, setting.label);
      if ("description" in setting) expectComplete(`${setting.id}.description`, setting.description);
      if ("options" in setting)
        for (const option of setting.options ?? []) expectComplete(`${setting.id}.${option.value}`, option.label);
    }
  });
});
