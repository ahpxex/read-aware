import { beforeEach, describe, expect, test } from "bun:test";
import {
  customTypographyFromPresets,
  DEFAULT_READER_PREFERENCES,
  getReaderPreferences,
  normalizeCustomTypography,
  READER_PREFERENCES_KEY,
  readingModeForBook,
  saveReaderPreferences,
} from "./reader-settings";
import { isFixedLayoutFormat } from "@/features/reader/lib/foliate-engine";
import { getReaderOverrides, READER_OVERRIDES_KEY, saveReaderOverrides } from "./reader-overrides";
import { installFileGlobals, memoryStorage } from "@tests/helpers/file-globals";

const storage = new Map<string, string>();
installFileGlobals({ localStorage: memoryStorage(storage) });

beforeEach(() => storage.clear());

describe("normalizeCustomTypography", () => {
  test("clamps to the limits and snaps to the step", () => {
    expect(
      normalizeCustomTypography({
        fontSizePx: 99,
        lineHeight: 1.234,
        paragraphSpacingEm: 0.84,
        pageMarginPercent: -3,
        textIndentEm: 2.24,
      }),
    ).toEqual({ fontSizePx: 40, lineHeight: 1.25, paragraphSpacingEm: 0.8, pageMarginPercent: 0, textIndentEm: 2 });
  });

  test("rejects non-objects and any non-finite field", () => {
    for (const junk of [
      null,
      4,
      "x",
      [],
      { fontSizePx: 18 },
      { fontSizePx: Number.NaN, lineHeight: 2, paragraphSpacingEm: 1, pageMarginPercent: 5, textIndentEm: null },
    ]) {
      expect(normalizeCustomTypography(junk)).toBeUndefined();
    }
  });

  test("a null indent survives; a missing one drops the object", () => {
    const valid = { fontSizePx: 18, lineHeight: 1.8, paragraphSpacingEm: 1, pageMarginPercent: 8, textIndentEm: null };
    expect(normalizeCustomTypography(valid)).toEqual(valid);
    expect(normalizeCustomTypography({ ...valid, textIndentEm: undefined })).toBeUndefined();
  });
});

describe("customTypographyFromPresets", () => {
  test("seeds the exact values behind the presets", () => {
    expect(
      customTypographyFromPresets(
        {
          ...DEFAULT_READER_PREFERENCES,
          fontSize: "medium",
          lineSpacing: "comfortable",
          paragraphSpacing: "normal",
          pageMargins: "wide",
          textIndent: "two",
          readingMode: "scroll",
        },
        { width: 1200, height: 800, language: "zh" },
      ),
    ).toEqual({ fontSizePx: 17, lineHeight: 1.85, paragraphSpacingEm: 1.2, pageMarginPercent: 22, textIndentEm: 2 });
  });

  test("seeds the line height the text is read at in its own script", () => {
    const seed = (language: string | undefined) =>
      customTypographyFromPresets(DEFAULT_READER_PREFERENCES, { width: 1200, height: 800, language }).lineHeight;
    expect(seed("en")).toBe(1.6);
    expect(seed("ru")).toBe(1.6);
    expect(seed("ja")).toBe(1.85);
    expect(seed("und")).toBe(1.85);
  });
});

describe("reader preferences persistence", () => {
  test("round-trips the new fields through getReaderPreferences", () => {
    saveReaderPreferences({
      ...DEFAULT_READER_PREFERENCES,
      typographyMode: "custom",
      textIndent: "two",
      customTypography: {
        fontSizePx: 21,
        lineHeight: 1.75,
        paragraphSpacingEm: 0.8,
        pageMarginPercent: 10,
        textIndentEm: 2,
      },
    });
    const prefs = getReaderPreferences();
    expect(prefs.typographyMode).toBe("custom");
    expect(prefs.textIndent).toBe("two");
    expect(prefs.customTypography).toEqual({
      fontSizePx: 21,
      lineHeight: 1.75,
      paragraphSpacingEm: 0.8,
      pageMarginPercent: 10,
      textIndentEm: 2,
    });
  });

  test("a legacy store without the new fields reads as preset/book/undefined", () => {
    const { typographyMode: _m, textIndent: _i, customTypography: _c, ...legacy } = DEFAULT_READER_PREFERENCES;
    storage.set(READER_PREFERENCES_KEY, JSON.stringify(legacy));
    const prefs = getReaderPreferences();
    expect(prefs.typographyMode).toBe("preset");
    expect(prefs.textIndent).toBe("book");
    expect(prefs.customTypography).toBeUndefined();
  });

  test("junk values normalize instead of crashing", () => {
    storage.set(
      READER_PREFERENCES_KEY,
      JSON.stringify({ typographyMode: "bogus", textIndent: 9, customTypography: "nope" }),
    );
    const prefs = getReaderPreferences();
    expect(prefs.typographyMode).toBe("preset");
    expect(prefs.textIndent).toBe("book");
    expect(prefs.customTypography).toBeUndefined();
  });
});

describe("reader overrides persistence", () => {
  test("book overrides normalize the new fields too", () => {
    saveReaderOverrides({
      "book-1": {
        scope: "book",
        settings: {
          ...DEFAULT_READER_PREFERENCES,
          typographyMode: "bogus" as never,
          customTypography: { fontSizePx: 5 } as never,
        },
      },
    });
    const settings = getReaderOverrides()["book-1"]!.settings;
    expect(settings.typographyMode).toBe("preset");
    expect(settings.customTypography).toBeUndefined();
  });

  test("legacy overrides without the fields keep working", () => {
    const { typographyMode: _m, textIndent: _i, ...legacy } = DEFAULT_READER_PREFERENCES;
    storage.set(READER_OVERRIDES_KEY, JSON.stringify({ b: { scope: "book", settings: legacy } }));
    const settings = getReaderOverrides()["b"]!.settings;
    expect(settings.typographyMode).toBe("preset");
    expect(settings.textIndent).toBe("book");
  });
});

// Fixed-layout books once shared the reflowable mode, which forced PDFs into
// whatever layout the reader chose for novels (a two-page spread on desktop).
describe("the fixed-layout reading-mode axis", () => {
  test("a store written before the split reads its fixed-layout axis as continuous scroll", () => {
    const { fixedLayoutReadingMode: _f, ...legacy } = DEFAULT_READER_PREFERENCES;
    storage.set(READER_PREFERENCES_KEY, JSON.stringify({ ...legacy, readingMode: "paginated-double" }));
    const prefs = getReaderPreferences();
    expect(prefs.readingMode).toBe("paginated-double");
    expect(prefs.fixedLayoutReadingMode).toBe("scroll");
  });

  test("junk reading modes fall back to each axis's default", () => {
    storage.set(READER_PREFERENCES_KEY, JSON.stringify({ readingMode: "sideways", fixedLayoutReadingMode: 3 }));
    const prefs = getReaderPreferences();
    expect(prefs.readingMode).toBe(DEFAULT_READER_PREFERENCES.readingMode);
    expect(prefs.fixedLayoutReadingMode).toBe("scroll");
  });

  test("an explicit fixed-layout choice persists apart from the reflowable one", () => {
    saveReaderPreferences({
      ...DEFAULT_READER_PREFERENCES,
      readingMode: "scroll",
      fixedLayoutReadingMode: "paginated-single",
    });
    const prefs = getReaderPreferences();
    expect(prefs.readingMode).toBe("scroll");
    expect(prefs.fixedLayoutReadingMode).toBe("paginated-single");
  });

  test("a PDF or comic opens on the fixed-layout axis while an EPUB keeps its own", () => {
    const settings = { readingMode: "paginated-double", fixedLayoutReadingMode: "scroll" } as const;
    for (const format of ["pdf", "cbz", "cbr"])
      expect(readingModeForBook(settings, isFixedLayoutFormat(format))).toBe("scroll");
    for (const format of ["epub", "mobi", "azw3", "fb2", "txt", null, undefined])
      expect(readingModeForBook(settings, isFixedLayoutFormat(format))).toBe("paginated-double");
  });
});
