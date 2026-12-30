/**
 * The reader's typography rules, held for any settings, window and writing.
 * What they come to on a page is checked by the `typography-fuzz` runtime
 * suite, in a real layout engine.
 *
 * Run longer with TYPOGRAPHY_CASES=100000, and replay a reported failure with
 * TYPOGRAPHY_SEED=<seed>. A failure prints its shrunk case; keep it as a named
 * test beside the rule it broke.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { JSDOM } from "jsdom";
import {
  curatedFont,
  customTypography,
  isAlphabet,
  presetSettings,
  readerSettings,
  readerWindow,
  readingMode,
  script,
  typographyRuns,
  writing,
} from "@tests/helpers/reader-typography-arbitrary";
import { isAlphabeticText } from "@/features/reader/lib/book-language";
import { markReaderScript } from "@/features/reader/lib/reader-document-layout";
import { CURATED_FONTS } from "./curated-font-catalog";
import { hanPunctuation } from "./han-punctuation";
import {
  layoutForReadingMode,
  readerLayoutAttributes,
  readerLayoutSpacing,
  resolveReaderTypography,
} from "./reader-css";
import {
  curatedFontId,
  customTypographyFromPresets,
  normalizeCustomTypography,
  READER_CUSTOM_TYPOGRAPHY_LIMITS,
  READER_PAGE_MARGINS,
  readerLineHeight,
  snapCustomTypographyValue,
  type ReaderSettings,
} from "./reader-settings";
import { readerFontSizeAdjust } from "./reader-x-height";

const runs = typographyRuns(1000, { cases: process.env.TYPOGRAPHY_CASES, seed: process.env.TYPOGRAPHY_SEED });
const timeoutMs = Math.max(30_000, runs.numRuns * 30);
const holds = (name: string, property: fc.IRawProperty<unknown>) =>
  test(name, () => fc.assert(property as fc.IProperty<unknown>, runs), timeoutMs);

/** The columns a window of this shape shows (see `applyMaxInlineSize`). */
const columnsIn = (settings: ReaderSettings, { width, height }: { width: number; height: number }) =>
  width > height ? layoutForReadingMode(settings.readingMode).maxColumnCount : 1;

/** The page the paginator makes of the attributes (see its `#top` grid and `#beforeRender`), in px. */
function pageOf(settings: ReaderSettings, width: number, columns: number) {
  const attributes = readerLayoutAttributes(settings, settings.readingMode, width, columns, 800);
  const gap = Number.parseFloat(attributes.gap) / 100;
  const cap = Number.parseFloat(attributes["max-inline-size"]);
  const { bodyPadding } = readerLayoutSpacing(settings, settings.readingMode);
  const padding = Number.parseFloat(bodyPadding.inline) * 16;
  const columnGap = gap / (1 - gap);
  const paged = Math.min(cap * columns, width * (1 - gap));
  const body =
    settings.readingMode === "scroll"
      ? Math.min(cap, width * (1 - 2 * columnGap))
      : paged / columns - columnGap * paged;
  return { gap, cap, line: body - 2 * padding, padding };
}

describe("the page", () => {
  holds(
    "whatever the settings, the layout is a page that can be shown, with its columns",
    fc.property(readerSettings, readerWindow, (settings, page) => {
      const columns = columnsIn(settings, page);
      const { gap, cap, line } = pageOf(settings, page.width, columns);
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThan(0.5);
      expect(cap).toBeGreaterThan(0);
      expect(line).toBeGreaterThan(0);
      // The engine shows as many columns as the cap leaves room for.
      if (columns === 2 && page.width > 1024) expect(Math.ceil(page.width / cap)).toBeGreaterThanOrEqual(2);
    }),
  );

  holds(
    "no line is longer than its measure, and with room beside it none is shorter",
    fc.property(presetSettings, readerWindow, (settings, page) => {
      const { measureEm } = READER_PAGE_MARGINS[settings.pageMargins];
      if (measureEm === null) return;
      const fontSize = resolveReaderTypography(settings).fontSizeRem * 16;
      const columns = columnsIn(settings, page);
      const { line, padding } = pageOf(settings, page.width, columns);
      expect(line / fontSize).toBeLessThan(measureEm + 0.3);
      const least = Number.parseFloat(readerLayoutSpacing(settings, settings.readingMode, columns).gap) / 100;
      const side = settings.readingMode === "scroll" ? least / (1 - least) : least;
      const wanted = columns * (measureEm * fontSize + 2 * padding);
      const room = page.width * (1 - (columns + 1) * side) - wanted;
      if (room > 2) expect(line / fontSize).toBeGreaterThan(measureEm - 0.001);
    }),
  );

  holds(
    "a vertical line is no longer than its measure, and never longer than the window is high",
    fc.property(presetSettings, readerWindow, (settings, page) => {
      const attributes = (width: number) =>
        readerLayoutAttributes(settings, settings.readingMode, width, columnsIn(settings, page), page.height);
      const cap = Number.parseFloat(attributes(page.width)["max-vertical-inline-size"]);
      expect(cap).toBeGreaterThan(0);
      expect(cap).toBeLessThanOrEqual(page.height);
      const { measureEm } = READER_PAGE_MARGINS[settings.pageMargins];
      if (measureEm === null) return expect(cap).toBe(page.height);
      const fontSize = resolveReaderTypography(settings).fontSizeRem * 16;
      if (page.height > 2 * measureEm * fontSize) expect(cap).toBeGreaterThan(measureEm * fontSize);
    }),
  );

  holds(
    "a wider window never makes a line shorter",
    fc.property(presetSettings, readerWindow, fc.integer({ min: 1, max: 1500 }), (settings, page, more) => {
      const columns = columnsIn(settings, page);
      const line = (width: number) => pageOf(settings, width, columns).line;
      expect(line(page.width + more)).toBeGreaterThan(line(page.width) - 1);
    }),
  );

  holds(
    "wider page margins never make a line longer",
    fc.property(presetSettings, readerWindow, (settings, page) => {
      const columns = columnsIn(settings, page);
      // From lines that fill the page to the shortest measure.
      const presets = Object.entries(READER_PAGE_MARGINS) as [
        ReaderSettings["pageMargins"],
        { measureEm: number | null },
      ][];
      const lines = presets
        .sort(([, a], [, b]) => (b.measureEm ?? Infinity) - (a.measureEm ?? Infinity))
        .map(([pageMargins]) => pageOf({ ...settings, pageMargins }, page.width, columns).line);
      for (const [index, line] of lines.entries())
        if (index > 0) expect(line).toBeLessThanOrEqual(lines[index - 1]! + 1);
    }),
  );

  holds(
    "the size of the text changes the width of a measured column in proportion, not its count of letters",
    fc.property(presetSettings, readingMode, (settings, mode) => {
      const { measureEm } = READER_PAGE_MARGINS[settings.pageMargins];
      if (measureEm === null) return;
      const columns = layoutForReadingMode(mode).maxColumnCount;
      const { line } = pageOf({ ...settings, readingMode: mode }, 6000, columns);
      expect(line / (resolveReaderTypography(settings).fontSizeRem * 16)).toBeCloseTo(measureEm, 0);
    }),
  );
});

describe("exact numbers", () => {
  holds(
    "are kept as they are, however often they are stored and read",
    fc.property(customTypography, (custom) => {
      expect(normalizeCustomTypography(custom)).toEqual(custom);
      expect(normalizeCustomTypography(JSON.parse(JSON.stringify(custom)))).toEqual(custom);
    }),
  );

  holds(
    "come out within their limits or not at all, whatever was stored",
    fc.property(
      fc.oneof(
        fc.anything(),
        fc.record(
          Object.fromEntries(
            Object.keys(READER_CUSTOM_TYPOGRAPHY_LIMITS).map((key) => [
              key,
              fc.oneof({ weight: 6, arbitrary: fc.double() }, fc.constant(null), fc.string()),
            ]),
          ),
          { requiredKeys: [] },
        ),
      ),
      (stored) => {
        const custom = normalizeCustomTypography(stored);
        if (!custom) return;
        for (const [key, { min, max }] of Object.entries(READER_CUSTOM_TYPOGRAPHY_LIMITS)) {
          const value = custom[key as keyof typeof custom];
          if (value === null) {
            expect(key).toBe("textIndentEm");
            continue;
          }
          expect(value).toBeGreaterThanOrEqual(min);
          expect(value).toBeLessThanOrEqual(max);
          expect(snapCustomTypographyValue(key as keyof typeof READER_CUSTOM_TYPOGRAPHY_LIMITS, value)).toBe(value);
        }
      },
    ),
  );

  holds(
    "taken over from the presets, leave the page as it was",
    fc.property(
      presetSettings,
      readerWindow,
      fc.constantFrom("zh", "en", "ru", "ja", undefined),
      (settings, page, language) => {
        const custom = customTypographyFromPresets(settings, { ...page, language });
        expect(normalizeCustomTypography(custom)).toEqual(custom);
        const before = resolveReaderTypography(settings);
        const exact: ReaderSettings = { ...settings, typographyMode: "custom", customTypography: custom };
        const after = resolveReaderTypography(exact);
        expect(after.fontSizeRem).toBeCloseTo(before.fontSizeRem, 5);
        expect(Number(after.lineHeight)).toBe(Number(readerLineHeight(settings.lineSpacing, language)));
        expect(after.paragraphSpacing).toBe(before.paragraphSpacing);
        // The margin is a whole percentage, so the lines may move by a step of it.
        const { min, max } = READER_CUSTOM_TYPOGRAPHY_LIMITS.pageMarginPercent;
        if (custom.pageMarginPercent === min || custom.pageMarginPercent === max) return;
        if (READER_PAGE_MARGINS[settings.pageMargins].measureEm === null) return;
        const columns = columnsIn(settings, page);
        const moved = pageOf(exact, page.width, columns).line - pageOf(settings, page.width, columns).line;
        expect(Math.abs(moved)).toBeLessThan(page.width * 0.02 + 26);
      },
    ),
  );
});

describe("the writing", () => {
  // One document for every case: jsdom's `closest` takes longer with each
  // document its window has made, and a long run would come to a crawl.
  const { window } = new JSDOM();
  const doc = window.document;
  const mark = (html: string, lang?: string) => {
    doc.body.innerHTML = html;
    doc.documentElement.lang = lang ?? "";
    globalThis.NodeFilter ??= window.NodeFilter;
    markReaderScript(doc);
    const { documentElement: root } = doc;
    return { alphabetic: root.hasAttribute("data-ra-alphabetic"), han: root.hasAttribute("data-ra-han") };
  };
  const letters = fc.integer({ min: 40, max: 9000 });
  const declared = fc.constantFrom(undefined, "en", "zh", "ja", "fr-CA", "ru", "und", "not a language");

  holds(
    "tells a page's script, whatever language the book declares",
    fc.property(
      script.chain((name) => fc.tuple(fc.constant(name), writing(name, letters))),
      declared,
      ([name, text], lang) => {
        expect(mark(`<p>${text}</p>`, lang)).toEqual({ alphabetic: isAlphabet(name), han: name === "han" });
      },
    ),
  );

  holds(
    "is not taken for another by a few quoted words, nor by code",
    fc.property(
      fc
        .constantFrom("latin" as const, "cyrillic" as const, "han" as const)
        .chain((name) => fc.tuple(fc.constant(name), writing(name, fc.integer({ min: 400, max: 1500 })))),
      fc.constantFrom("latin" as const, "han" as const).chain((name) => writing(name, fc.integer({ min: 1, max: 25 }))),
      writing("latin", letters),
      ([name, text], quoted, code) => {
        expect(mark(`<pre>${code}</pre><p>${quoted}</p><p>${text}</p><code>${code}</code>`)).toEqual({
          alphabetic: isAlphabet(name),
          han: name === "han",
        });
      },
    ),
  );

  holds(
    "is never both an alphabet and Chinese, however it is mixed",
    fc.property(
      fc.array(
        script.chain((name) =>
          writing(name, fc.oneof(fc.integer({ min: 1, max: 60 }), fc.integer({ min: 1, max: 5000 }))),
        ),
        { minLength: 1, maxLength: 4 },
      ),
      declared,
      fc.boolean(),
      (parts, lang, apart) => {
        const html = apart ? parts.map((part) => `<p>${part}</p>`).join("") : `<p>${parts.join(" ")}</p>`;
        const { alphabetic, han } = mark(html, lang);
        expect(alphabetic && han).toBe(false);
      },
    ),
  );

  test("a page that opens with Chinese and goes on in English is told by its opening", () => {
    // Found at random: the two marks looked at different lengths of one long
    // piece of text, and the page came out as both.
    expect(mark(`<p>${"这是中文".repeat(1000)}${"and goes on in English ".repeat(3000)}</p>`)).toEqual({
      alphabetic: false,
      han: true,
    });
  });

  holds(
    "does not change with its case, digits or punctuation",
    fc.property(
      script.chain((name) => writing(name, letters)),
      fc.string({ unit: fc.constantFrom(..."0123456789 .,;:!?()[]“”…—·，。、".split("")), maxLength: 400 }),
      (text, noise) => {
        expect(isAlphabeticText(noise + text.toUpperCase())).toBe(isAlphabeticText(text));
      },
    ),
  );

  holds(
    "in an alphabet has the closer lines",
    fc.property(presetSettings, ({ lineSpacing }) => {
      expect(Number(readerLineHeight(lineSpacing, "en"))).toBeLessThan(Number(readerLineHeight(lineSpacing, "zh")));
    }),
  );
});

describe("the font", () => {
  holds(
    "of the system is drawn as tall as Inter, and never more than a quarter larger than it is",
    fc.property(fc.string({ minLength: 1 }), fc.double({ min: 0.05, max: 1, noNaN: true }), (family, xHeight) => {
      const adjust = readerFontSizeAdjust(`system:${family}`, () => xHeight)!;
      expect(adjust).toBeLessThanOrEqual(0.546);
      expect(adjust / xHeight).toBeLessThan(1.27);
      if (xHeight >= 0.4368) expect(adjust).toBe(0.546);
    }),
  );

  holds(
    "lends Chinese its punctuation in a Latin face only, and never takes the apostrophe",
    fc.property(curatedFont, (font) => {
      const kind = CURATED_FONTS.find(({ id }) => id === curatedFontId(font))!.kind;
      const punctuation = hanPunctuation(font);
      expect(punctuation === null).toBe(kind === "cjk");
      expect(readerFontSizeAdjust(font) === null).toBe(kind === "cjk");
      for (const [, range] of punctuation?.css.matchAll(/unicode-range: ([^;]+);/g) ?? [])
        for (const part of range!.split(",")) {
          const [first, last = first] = part
            .trim()
            .slice(2)
            .split("-")
            .map((hex) => Number.parseInt(hex, 16));
          for (const code of [0x2018, 0x2019, 0x27]) expect(code >= first! && code <= last!).toBe(false);
        }
    }),
  );
});
