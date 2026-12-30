import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import manifest from "../manifest.json";

/**
 * The host validates the manifest at install/activation with strict grammars
 * (apps/web features/plugins/lib/plugin-theme.ts). These tests keep this
 * plugin honest against the same rules, so a palette tweak that would be
 * rejected at runtime fails here first.
 */

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNC_COLOR = /^(?:rgb|rgba|hsl|hsla)\(\s*[\d.,%\s/-]+\)$/;

/** The app's translation tags; `en` is each bundle's `default`. */
const LOCALES = ["zh-Hans", "zh-Hant", "ja", "ru", "fr", "de", "es", "ko", "pt-BR", "it", "tr"];

function isThemeColor(value: string): boolean {
  return HEX_COLOR.test(value) || FUNC_COLOR.test(value);
}

/** WCAG contrast of `text`, which may be translucent, on an opaque ground. */
function contrast(text: string, ground: string): number {
  const parse = (color: string) =>
    color.startsWith("#")
      ? [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16))
      : (color.match(/[\d.]+/g) ?? []).map(Number);
  const under = parse(ground);
  const over = parse(text);
  const luminance = (color: number[]) => {
    const [r, g, b] = color.map((value) => {
      const part = value / 255;
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const alpha = over[3] ?? 1;
  const seen = under.map((value, index) => over[index]! * alpha + value * (1 - alpha));
  const [low, high] = [luminance(seen), luminance(under)].sort((a, b) => a - b);
  return (high! + 0.05) / (low! + 0.05);
}

describe("editorial-themes manifest", () => {
  test("declares the ui:themes permission", () => {
    expect(manifest.permissions).toContain("ui:themes");
  });

  test("every font file exists and is a plain relative woff2 path", () => {
    for (const font of manifest.fonts) {
      expect(font.files.length).toBeGreaterThan(0);
      for (const file of font.files) {
        expect(file.path).toMatch(/^(?!\.)[A-Za-z0-9._-]+(\/(?!\.)[A-Za-z0-9._-]+)*\.woff2$/);
        expect(existsSync(join(import.meta.dir, "..", file.path))).toBe(true);
      }
    }
  });

  test("every color passes the host's strict color grammar", () => {
    for (const theme of manifest.themes) {
      for (const value of Object.values(theme.app ?? {})) {
        expect(isThemeColor(value)).toBe(true);
      }
      for (const value of Object.values(theme.reader?.palette ?? {})) {
        expect(isThemeColor(value)).toBe(true);
      }
    }
  });

  test("themes cover both polarities and reference a declared font", () => {
    const fontIds = new Set(manifest.fonts.map((font) => font.id));
    const polarities = new Set(manifest.themes.map((theme) => theme.polarity));
    expect(polarities).toEqual(new Set(["light", "dark"]));
    for (const theme of manifest.themes) {
      const family = theme.reader?.typography?.fontFamily;
      if (family?.startsWith("plugin:")) {
        expect(fontIds.has(family.slice("plugin:".length))).toBe(true);
      }
      // The six-color palette is complete.
      expect(Object.keys(theme.reader?.palette ?? {}).sort()).toEqual([
        "bg",
        "faint",
        "muted",
        "rule",
        "selection",
        "text",
      ]);
    }
  });

  test("names and describes the plugin in each app language", () => {
    const translations = manifest.translations as Record<string, { name: string; description: string }>;
    expect(Object.keys(translations).sort()).toEqual([...LOCALES].sort());
    for (const locale of LOCALES) {
      expect(translations[locale]!.name.trim(), locale).not.toBe("");
      expect(translations[locale]!.description.trim(), locale).not.toBe("");
    }
  });

  test("every theme name has a non-empty translation for each app language", () => {
    for (const theme of manifest.themes) {
      const name = theme.name as { default: string; translations: Record<string, string> };
      expect(name.default.trim()).not.toBe("");
      expect(Object.keys(name.translations).sort()).toEqual([...LOCALES].sort());
      for (const locale of LOCALES) expect(name.translations[locale]!.trim(), `${theme.id} ${locale}`).not.toBe("");
    }
  });

  test("text reads at 4.5:1 on every ground it lies on", () => {
    for (const { app, reader } of manifest.themes) {
      for (const text of [app.fg, app.fgMuted, app.fgSubtle]) {
        for (const ground of [app.paper, app.mainSurface, app.surface, app.fill, app.fillStrong]) {
          expect(contrast(text, ground)).toBeGreaterThanOrEqual(4.5);
        }
      }
      for (const text of [reader.palette.text, reader.palette.muted]) {
        expect(contrast(text, reader.palette.bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
