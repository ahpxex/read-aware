import { describe, expect, test } from "bun:test";
import {
  customTypographyFromPresets,
  DEFAULT_READER_SETTINGS,
  type ReadingMode,
  type ReaderParagraphSpacing,
  type ReaderSettings,
} from "./reader-settings";
import { BUILTIN_READER_PALETTES } from "./reader-theme";
import {
  buildReaderContentCss,
  buildReaderStyles,
  getReaderPreviewStyle,
  type ReaderSide,
  readerLayoutAttributes,
  readerLayoutSpacing,
  readerPageLayout,
  readerTextMargins,
  resolveReaderTypography,
} from "./reader-css";

describe("buildReaderContentCss", () => {
  const build = () => buildReaderContentCss(DEFAULT_READER_SETTINGS, { palette: BUILTIN_READER_PALETTES.dark });

  test("declares the epub namespace before any rule", () => {
    expect(build().trimStart()).toStartWith("@namespace");
  });

  test("no choice but the font's touches the stylesheet that loads the faces", () => {
    const face = "@font-face { font-family: X; src: url(x.woff2); }";
    const styles = (settings: Partial<ReaderSettings>, palette = BUILTIN_READER_PALETTES.warm) =>
      buildReaderStyles({ ...DEFAULT_READER_SETTINGS, ...settings }, { palette, fontFaceCss: face });
    const before = styles({});
    expect(before.fontFaces).toContain(face);
    for (const after of [
      styles({}, BUILTIN_READER_PALETTES.dark),
      styles({ fontSize: "large" }),
      styles({ lineSpacing: "compact", textAlign: "justify" }),
    ]) {
      expect(after.rules).not.toBe(before.rules);
      expect(after.rules).not.toContain("@font-face");
      expect(after.fontFaces).toBe(before.fontFaces);
    }
  });

  test("forces the theme color onto every element, so a pinned near-black loses", () => {
    const css = build();

    expect(css).toContain("color: inherit !important");
    expect(css).toContain("background-color: transparent !important");
    expect(css).toContain("line-height: inherit !important");
  });

  test("leaves the heading line-heights to win by source order", () => {
    const css = build();

    expect(css.indexOf("line-height: inherit")).toBeLessThan(css.indexOf("h1 {"));
    expect(css.indexOf("line-height: inherit")).toBeLessThan(css.indexOf("pre {"));
  });

  test("does not flatten font-size or font-weight — those carry the book's emphasis", () => {
    // Two blocks share this selector; the theme one is the block with color.
    const blanket =
      build()
        .match(/body :where\(\*\) \{[^}]*\}/g)
        ?.find((block) => block.includes("color: inherit")) ?? "";

    expect(blanket).toContain("line-height: inherit");
    expect(blanket).not.toContain("font-size");
    expect(blanket).not.toContain("font-weight");
  });

  test("the default alignment declares nothing, leaving the book's own", () => {
    const css = buildReaderContentCss(
      { ...DEFAULT_READER_SETTINGS, textAlign: "book" },
      { palette: BUILTIN_READER_PALETTES.warm },
    );

    // Not "defaults to start" — the body-level rule is genuinely absent, so a
    // publisher's justify stands and nothing has to out-specify it. (Table
    // cells and captions keep their own alignment; they are not the setting.)
    expect(css).not.toMatch(/body,\s*body :where\(p/);
    expect(css).not.toMatch(/text-align:\s*justify/);
  });

  test("a forced alignment reaches body text but spares headings", () => {
    for (const align of ["start", "justify"] as const) {
      const css = buildReaderContentCss(
        { ...DEFAULT_READER_SETTINGS, textAlign: align },
        { palette: BUILTIN_READER_PALETTES.warm },
      );
      const rule = css.match(/body,\s*body :where\([^)]*\) \{[^}]*\}/)?.[0] ?? "";

      expect(rule).toContain(`text-align: ${align} !important`);
      expect(rule).toContain("p, li, dd, blockquote");
      // A centered chapter title must survive the setting.
      expect(rule).not.toMatch(/\bh[1-6]\b/);
    }
  });

  test("the centered caption rule still wins over a forced alignment", () => {
    const css = buildReaderContentCss(
      { ...DEFAULT_READER_SETTINGS, textAlign: "justify" },
      { palette: BUILTIN_READER_PALETTES.warm },
    );

    expect(css.indexOf("text-align: justify")).toBeLessThan(css.indexOf("figcaption {"));
  });

  test("hides EPUB 3 inline note asides (both attribute spellings)", () => {
    const css = build();

    expect(css).toContain('aside[epub|type~="footnote"]');
    expect(css).toContain('aside[epub\\:type~="footnote"]');
    expect(css).toContain('aside[role~="doc-footnote"]');
    // Section-level notes are whole endnote pages — they must stay visible.
    expect(css).not.toContain("section[epub|type");
  });
});

describe("getReaderPreviewStyle", () => {
  const spacings = [
    ["tight", "0.6em"],
    ["normal", "1.2em"],
    ["loose", "1.8em"],
  ] as const satisfies readonly (readonly [ReaderParagraphSpacing, string])[];

  for (const [paragraphSpacing, expected] of spacings) {
    test(`maps ${paragraphSpacing} paragraph spacing into the preview`, () => {
      const style = getReaderPreviewStyle(
        { ...DEFAULT_READER_SETTINGS, paragraphSpacing },
        { palette: BUILTIN_READER_PALETTES.warm },
      );

      expect(style["--ra-reader-preview-paragraph-spacing"]).toBe(expected);
    });
  }
});

const CUSTOM: ReaderSettings = {
  ...DEFAULT_READER_SETTINGS,
  typographyMode: "custom",
  customTypography: {
    fontSizePx: 21,
    lineHeight: 1.75,
    paragraphSpacingEm: 0.8,
    pageMarginPercent: 10,
    textIndentEm: 2,
  },
};

describe("resolveReaderTypography", () => {
  test("preset output is the tuned preset values", () => {
    const resolved = resolveReaderTypography(DEFAULT_READER_SETTINGS);
    expect(resolved.fontSize).toBe("1.0625rem");
    expect(resolved.lineHeight).toBe("1.85");
    expect(resolved.alphabeticLineHeight).toBe("1.6");
    expect(resolved.paragraphSpacing).toBe("1.2em");
    expect(resolved.textIndent).toBeNull();
    expect(resolved.margins.outerFraction).toBeNull();
    expect(resolved.margins.measureEm).toBe(38);
  });

  test("custom mode emits the exact numbers", () => {
    const resolved = resolveReaderTypography(CUSTOM);
    expect(resolved.fontSize).toBe("21px");
    expect(resolved.lineHeight).toBe("1.75");
    expect(resolved.paragraphSpacing).toBe("0.8em");
    expect(resolved.textIndent).toBe("2em");
    expect(resolved.margins.measureEm).toBeNull();
    expect(resolved.margins.outerFraction).toBe(0.1);
  });

  test("custom mode with no stored object seeds from the live presets — no visual jump", () => {
    const seeded = resolveReaderTypography({ ...DEFAULT_READER_SETTINGS, typographyMode: "custom" });
    const preset = resolveReaderTypography(DEFAULT_READER_SETTINGS);
    expect(seeded.fontSize).toBe("17px");
    expect(seeded.lineHeight).toBe(preset.lineHeight);
    expect(customTypographyFromPresets(DEFAULT_READER_SETTINGS).fontSizePx).toBe(17);
  });

  test("a large preset seeds the same size so switching modes does not move the text", () => {
    const large = { ...DEFAULT_READER_SETTINGS, fontSize: "large" as const };
    const seeded = resolveReaderTypography({ ...large, typographyMode: "custom" });
    expect(seeded.fontSize).toBe("19px");
    expect(Number.parseFloat(seeded.fontSize)).toBeCloseTo(resolveReaderTypography(large).fontSizeRem * 16);
  });
});

describe("buildReaderContentCss custom typography", () => {
  const build = (settings: ReaderSettings) =>
    buildReaderContentCss(settings, { palette: BUILTIN_READER_PALETTES.warm });

  test("emits the px font-size, unitless line-height and em paragraph spacing", () => {
    const css = build(CUSTOM);
    expect(css).toContain("font-size: 21px !important");
    expect(css).toContain("line-height: 1.75 !important");
    expect(css).toContain("margin-block-end: 0.8em !important");
  });

  test("emits a text-indent rule for a custom em value", () => {
    expect(build(CUSTOM)).toMatch(/body :where\(p\) \{\s*text-indent: 2em !important;\s*\}/);
  });

  /** What the reader's choice makes of the book's own paragraphs. */
  const paragraphIndent = (css: string) => css.match(/body :where\(p\) \{\s*text-indent: ([^;]*);/)?.[1] ?? null;

  test("book emits no indent rule; none forces 0; two forces 2em", () => {
    const indent = (extra: Partial<ReaderSettings>) => paragraphIndent(build({ ...CUSTOM, ...extra }));
    expect(indent({ customTypography: { ...CUSTOM.customTypography!, textIndentEm: null } })).toBeNull();
    expect(indent({ textIndent: "book", typographyMode: "preset" })).toBeNull();
    expect(indent({ textIndent: "none", typographyMode: "preset" })).toBe("0 !important");
    expect(indent({ textIndent: "two", typographyMode: "preset" })).toBe("2em !important");
  });

  test("an indent or alignment the reader chose is layered, so no publisher selector out-ranks it", () => {
    const css = build({ ...CUSTOM, textAlign: "start" });
    const layered = [...css.matchAll(/@layer readaware-reader-choice \{([\s\S]*?\})\s*\}/g)].map((match) => match[1]);
    expect(layered).toHaveLength(2);
    expect(layered.join("")).toContain("text-align: start !important");
    expect(layered.join("")).toContain("text-indent: 2em !important");
    // Following the book claims nothing, so nothing is layered.
    expect(build(DEFAULT_READER_SETTINGS)).not.toContain("@layer");
  });

  test("preset defaults produce the preset values", () => {
    const css = build(DEFAULT_READER_SETTINGS);
    expect(css).toContain("font-size: 17px !important");
    expect(css).toContain("line-height: 1.85 !important");
    expect(css).toContain("margin-block-end: 1.2em !important");
    expect(paragraphIndent(css)).toBeNull();
  });
});

const maxInlineSize = (settings: ReaderSettings, mode: ReaderSettings["readingMode"], width: number, columns: number) =>
  Number.parseFloat(readerLayoutAttributes(settings, mode, width, columns, 800)["max-inline-size"]);

describe("readerLayoutSpacing / readerLayoutAttributes custom margins", () => {
  test("custom pageMarginPercent maps to a matching gap (paginated) and its scroll inverse", () => {
    expect(readerLayoutSpacing(CUSTOM, "paginated-single").gap).toBe("10%");
    expect(readerLayoutSpacing(CUSTOM, "paginated-double").gap).toBe("10%");
    // scroll measures g/(1-g) of the width: the inverse fraction lands the
    // same visible margin.
    expect(readerLayoutSpacing(CUSTOM, "scroll").gap).toBe(`${(0.1 / 1.1) * 100}%`);
  });

  test("an exact margin leaves a spread's pages room for text", () => {
    const wide = { ...CUSTOM, customTypography: { ...CUSTOM.customTypography!, pageMarginPercent: 40 } };
    expect(readerLayoutSpacing(wide, "paginated-single").gap).toBe("40%");
    expect(readerLayoutSpacing(wide, "paginated-double").gap).toBe("25%");
  });

  test("custom fill measure divides by the spread columns", () => {
    expect(maxInlineSize(CUSTOM, "paginated-single", 1200, 1)).toBe(1200);
    expect(maxInlineSize(CUSTOM, "paginated-double", 1200, 2)).toBe(600);
    expect(maxInlineSize(CUSTOM, "scroll", 2000, 1)).toBe(2000);
  });
});

describe("the reading measure", () => {
  const MODES = [
    ["scroll", 1],
    ["paginated-single", 1],
    ["paginated-double", 2],
  ] as const;

  /** The width of a line in the text's own size, by the paginator's arithmetic. */
  const lineEm = (settings: ReaderSettings, mode: ReaderSettings["readingMode"], columns: number, width: number) => {
    const { fontSizeRem, margins } = resolveReaderTypography(settings);
    const attributes = readerLayoutAttributes(settings, mode, width, columns, 800);
    const size = Number.parseFloat(attributes["max-inline-size"]);
    const g = Number.parseFloat(attributes.gap) / 100;
    const padding = mode === "paginated-double" ? margins.spreadHorizontalPadding : margins.horizontalPadding;
    const page = Math.min(size * columns, width * (1 - g));
    const share = g / (1 - g);
    const column = mode === "scroll" ? Math.min(size, width * (1 - 2 * share)) : page / columns - page * share;
    return (column - 2 * Number.parseFloat(padding) * 16) / (fontSizeRem * 16);
  };

  for (const [mode, columns] of MODES) {
    test(`${mode}: a line holds as many letters at every size and on every wide window`, () => {
      for (const fontSize of ["xx-small", "medium", "xxx-large"] as const)
        for (const width of [2560, 3840]) {
          const settings = { ...DEFAULT_READER_SETTINGS, pageMargins: "wide" as const, fontSize };
          const em = lineEm(settings, mode, columns, width);
          expect(em).toBeGreaterThanOrEqual(38);
          expect(em).toBeLessThan(38.2);
        }
    });
  }

  test("a window too narrow for it gives each column its share, so a spread stays two pages", () => {
    const large = { ...DEFAULT_READER_SETTINGS, pageMargins: "wide" as const, fontSize: "xxx-large" as const };
    expect(maxInlineSize(large, "paginated-double", 1190, 2)).toBe(595);
    expect(maxInlineSize(large, "paginated-single", 700, 1)).toBe(700);
  });

  test("a spread shares what its lines leave over evenly, and keeps its least margin without any", () => {
    const wide = { ...DEFAULT_READER_SETTINGS, pageMargins: "wide" as const };
    // Two pages of 38em of 17px and 12px of padding on each side leave 580px of 1920.
    expect(readerLayoutAttributes(wide, "paginated-double", 1920, 2, 800)).toEqual({
      gap: "10.069%",
      margin: "20px",
      "max-inline-size": "960px",
      "max-vertical-inline-size": "755px",
    });
    expect(readerLayoutAttributes(wide, "paginated-double", 1200, 2, 800).gap).toBe("3%");
    // An upright page shows one column, centered by its cap.
    expect(readerLayoutAttributes(wide, "paginated-double", 1000, 1, 800)).toMatchObject({
      gap: "3%",
      "max-inline-size": "692px",
    });
  });

  // Each of these was first found by reader-typography.property.test.ts.
  test("narrower margins never make a line shorter, at any size", () => {
    const width = (pageMargins: ReaderSettings["pageMargins"]) =>
      lineEm({ ...DEFAULT_READER_SETTINGS, fontSize: "xxx-large", pageMargins }, "paginated-single", 1, 2560);
    // Sizes are whole pixels, a fiftieth of a letter here.
    expect(width("narrow")).toBeGreaterThan(width("medium") - 0.05);
  });

  test("an upright window shows one page, which takes an exact margin whole", () => {
    const wide = { ...CUSTOM, customTypography: { ...CUSTOM.customTypography!, pageMarginPercent: 40 } };
    expect(readerLayoutAttributes(wide, "paginated-double", 1000, 1, 800).gap).toBe("40%");
    expect(readerLayoutAttributes(wide, "paginated-double", 1600, 2, 800).gap).toBe("25%");
  });

  test("exact values start from lines as long as the preset's", () => {
    for (const [mode, columns] of MODES) {
      const preset = { ...DEFAULT_READER_SETTINGS, pageMargins: "wide" as const, readingMode: mode };
      const page = { width: 1512, height: 900, language: "zh" };
      const seeded = {
        ...preset,
        typographyMode: "custom" as const,
        customTypography: customTypographyFromPresets(preset, page),
      };
      const exact = lineEm(seeded, mode, columns, page.width);
      // Whole percents of the page's width are the finest step there is.
      expect(Math.abs(exact - Math.min(38, lineEm(preset, mode, columns, page.width)))).toBeLessThan(1.5);
    }
  });
});

describe("headings and scripts", () => {
  const css = (settings: Partial<ReaderSettings> = {}) =>
    buildReaderContentCss({ ...DEFAULT_READER_SETTINGS, ...settings }, { palette: BUILTIN_READER_PALETTES.warm });

  test("headings and their spacing follow the text size", () => {
    for (const [fontSize, size] of [
      ["xx-small", "13px"],
      ["xxx-large", "28px"],
    ] as const) {
      const sheet = css({ fontSize });
      expect(sheet).toContain(`font-size: calc(${size} * 1.65) !important`);
      expect(sheet).toContain(`font-size: calc(${size} * 1.3) !important`);
    }
  });

  test("a document in an alphabet has its own line height, unless the reader gave an exact one", () => {
    expect(css()).toMatch(/html\[data-ra-alphabetic\] body \{\s*line-height: 1\.6 !important/);
    expect(css(CUSTOM)).toMatch(/html\[data-ra-alphabetic\] body \{\s*line-height: 1\.75 !important/);
  });

  test("heading tracking yields to the publisher's", () => {
    const tracking = css().match(/[^\n]*\{\s*letter-spacing:[^}]*\}/g) ?? [];
    expect(tracking).toHaveLength(3);
    for (const rule of tracking) {
      expect(rule.trim()).toStartWith(":where(");
      expect(rule).not.toContain("!important");
    }
  });
});

describe("setting the page", () => {
  const css = (settings: Partial<ReaderSettings> = {}, fontSizeAdjust: number | null = null) =>
    buildReaderContentCss(
      { ...DEFAULT_READER_SETTINGS, ...settings },
      { palette: BUILTIN_READER_PALETTES.warm, fontSizeAdjust },
    );
  const margins = (tag: string, sheet = css()) => {
    const [, top, bottom] =
      sheet.match(
        new RegExp(
          `\\n    ${tag} \\{\\s*margin-block-start: calc\\(17px \\* ([\\d.]+)\\) !important; margin-block-end: calc\\(17px \\* ([\\d.]+)\\)`,
        ),
      ) ?? [];
    return { top: Number(top), bottom: Number(bottom) };
  };

  test("a heading stands nearer to its text than paragraphs do to each other", () => {
    for (const tag of ["h2", "h3", "h4"]) {
      const { top, bottom } = margins(tag);
      expect(bottom).toBeLessThan(1.2);
      expect(top / bottom).toBeGreaterThan(3);
    }
  });

  // Each of these was first found by a random page or name, see the property tests.
  test("a book that sets its own root size or page width does not reach the reader's lengths", () => {
    const sheet = css();
    // A `rem` in the sheet is one of the book's document: `html { font-size: 62.5% }` would shrink it.
    expect(sheet).not.toMatch(/[\d.]rem\b/);
    expect(sheet).toMatch(/body \{[^}]*width: auto !important;/);
  });

  test("a font named over two lines cannot end the rule it stands in", () => {
    const sheet = css({ fontFamily: "system:Odd\n; } body { display: none" });
    expect(sheet).not.toContain("Odd\n");
    expect(sheet).toContain("Odd");
  });

  test("Chinese pages take their shared punctuation from a Chinese font, in a Latin reading font only", () => {
    expect(css({ fontFamily: "curated:inter" })).toContain('font-family: "ra-han-punctuation-sans", "Inter"');
    expect(css({ fontFamily: "curated:literata" })).toContain('font-family: "ra-han-punctuation-serif", "Literata"');
    for (const fontFamily of ["curated:lxgw", "system:Georgia"] as const)
      expect(css({ fontFamily })).not.toContain("ra-han-punctuation");
    // It must not reach code: its rule is no stronger than the font rule it repeats.
    expect(css().indexOf("data-ra-han")).toBeLessThan(css().indexOf("ui-monospace, SFMono-Regular"));
  });

  test("breaks lines for the whole paragraph in alphabets only", () => {
    // Content set in among the text goes by its own script, not by the book's.
    const rules = [...css().matchAll(/([^\n]*)\{\s*text-wrap: pretty;/g)].map((rule) => rule[1] ?? "");
    const book = rules.filter((selector) => !selector.includes("foliate-inset"));
    expect(book).toHaveLength(1);
    expect(book[0]).toContain("html[data-ra-alphabetic]");
  });

  test("evens the font out in alphabets, and leaves code alone", () => {
    expect(css({}, 0.546)).toMatch(/html\[data-ra-alphabetic\] body \{[^}]*font-size-adjust: 0\.546;/);
    expect(css()).not.toMatch(/font-size-adjust: \d/);
    expect(css()).toMatch(/samp \{\s*font-family: ui-monospace[^}]*font-size-adjust: none;/);
  });
});

describe("the width of the text", () => {
  const column = (pageMargins: "wide" | "medium" | "slim" | "narrow", width: number) =>
    Number.parseFloat(
      readerLayoutAttributes({ ...DEFAULT_READER_SETTINGS, pageMargins }, "scroll", width, 1, 800)["max-inline-size"],
    );

  test("each step is wider than the last, and the last takes the whole window however wide", () => {
    const steps = (["wide", "medium", "slim", "narrow"] as const).map((margins) => column(margins, 2560));
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(new Set(steps).size).toBe(4);
    expect(steps.at(-1)).toBe(2560);
  });
});

describe("readerTextMargins", () => {
  test("adds the gap or the safe area to the body's padding", () => {
    const narrow = { ...DEFAULT_READER_SETTINGS, typographyMode: "preset" as const, pageMargins: "narrow" as const };
    expect(readerTextMargins(narrow, "paginated-single", true)).toEqual({
      left: "calc(max(3%, var(--ra-safe-left), (100% - 100%) / 2 + 100% * 0.01546) + 0.75rem)",
      right: "calc(max(3%, var(--ra-safe-right), (100% - 100%) / 2 + 100% * 0.01546) + 0.75rem)",
    });
  });

  test("follows the text of a page wider than its measure, in one column or two", () => {
    const wide = { ...DEFAULT_READER_SETTINGS, typographyMode: "preset" as const, pageMargins: "wide" as const };
    // 38em of 17px and 24px of padding on each side, scaled up by the gap: 694 / (1 - 0.07 / 0.93).
    expect(readerTextMargins(wide, "paginated-single", false).left).toBe(
      "calc(max(7%, var(--ra-safe-left), (100% - min(100%, 751px)) / 2 + min(100%, 751px) * 0.03763) + 1.5rem)",
    );
    expect(readerTextMargins(wide, "paginated-double", false).left).toBe(
      "calc(max(3%, var(--ra-safe-left), (100% - 1340px) / 3) + 0.75rem)",
    );
    expect(readerTextMargins(wide, "paginated-double", true).left).toContain("min(100%, 692px)");
    expect(readerTextMargins(wide, "scroll", false).left).toBe(
      "calc(max(7.527%, var(--ra-safe-left), (100% - min(100%, 694px)) / 2) + 1.5rem)",
    );
  });
});

describe("readerPageLayout with content beside the text", () => {
  const layout = (mode: ReadingMode, width: number, height: number, wanted: ReaderSide | null) => {
    const { columns, side, verticalSide } = readerPageLayout(DEFAULT_READER_SETTINGS, mode, width, height, wanted);
    return { columns, side, verticalSide };
  };

  test("changes nothing while nothing is wanted there", () => {
    expect(readerPageLayout(DEFAULT_READER_SETTINGS, "paginated-double", 1400, 900)).toEqual(
      readerPageLayout(DEFAULT_READER_SETTINGS, "paginated-double", 1400, 900, null),
    );
    expect(layout("paginated-double", 1400, 900, null)).toEqual({ columns: 2, side: null, verticalSide: null });
  });

  test("a translation beside its paragraphs takes the second page's place", () => {
    expect(layout("paginated-double", 1400, 900, "beside")).toMatchObject({ columns: 1, side: "beside" });
    expect(layout("scroll", 1400, 900, "beside")).toMatchObject({ columns: 1, side: "beside" });
  });

  test("a margin keeps the spread where both pages have room for one", () => {
    expect(layout("paginated-double", 2000, 1000, "margin")).toMatchObject({ columns: 2, side: "margin" });
    expect(layout("paginated-double", 1100, 800, "margin")).toMatchObject({ columns: 1, side: "margin" });
  });

  test.each(["beside", "margin"] as const)("a phone has no room for %s", (wanted) => {
    expect(layout("paginated-single", 390, 844, wanted)).toMatchObject({ side: null });
  });
});
