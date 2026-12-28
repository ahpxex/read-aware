/**
 * Random reader settings, windows and writing, for the tests that hold the
 * reader's typography to its rules whatever the book and the settings are:
 * `reader-typography.property.test.ts` on the numbers and the
 * `typography-fuzz` runtime suite on laid-out pages.
 */
import fc from "fast-check";
import { CURATED_FONTS } from "@/features/settings/lib/curated-font-catalog";
import {
  DEFAULT_READER_SETTINGS,
  READER_CUSTOM_TYPOGRAPHY_LIMITS,
  READER_FONT_SIZE_REM,
  READER_FONT_WEIGHTS,
  READER_LINE_HEIGHT,
  READER_PAGE_MARGINS,
  READER_PARAGRAPH_SPACING_EM,
  snapCustomTypographyValue,
  toCuratedFont,
  type ReaderCustomTypography,
  type ReaderFontFamily,
  type ReaderSettings,
  type ReadingMode,
} from "@/features/settings/lib/reader-settings";

const keyOf = <T extends object>(table: T) => fc.constantFrom(...(Object.keys(table) as (keyof T)[]));

const customValue = (key: keyof typeof READER_CUSTOM_TYPOGRAPHY_LIMITS) => {
  const { min, max } = READER_CUSTOM_TYPOGRAPHY_LIMITS[key];
  return fc.double({ min, max, noNaN: true }).map((value) => snapCustomTypographyValue(key, value));
};

export const customTypography: fc.Arbitrary<ReaderCustomTypography> = fc.record({
  fontSizePx: customValue("fontSizePx"),
  lineHeight: customValue("lineHeight"),
  paragraphSpacingEm: customValue("paragraphSpacingEm"),
  pageMarginPercent: customValue("pageMarginPercent"),
  textIndentEm: fc.option(customValue("textIndentEm")),
});

export const readingMode = fc.constantFrom<ReadingMode>("scroll", "paginated-single", "paginated-double");

export const curatedFont: fc.Arbitrary<ReaderFontFamily> = fc
  .constantFrom(...CURATED_FONTS)
  .map((font) => toCuratedFont(font.id));

/** Settings as the presets make them. */
export const presetSettings: fc.Arbitrary<ReaderSettings> = fc
  .record({
    fontFamily: curatedFont,
    fontSize: keyOf(READER_FONT_SIZE_REM),
    fontWeight: keyOf(READER_FONT_WEIGHTS),
    lineSpacing: keyOf(READER_LINE_HEIGHT),
    paragraphSpacing: keyOf(READER_PARAGRAPH_SPACING_EM),
    pageMargins: keyOf(READER_PAGE_MARGINS),
    textAlign: fc.constantFrom("book" as const, "start" as const, "justify" as const),
    textIndent: fc.constantFrom("book" as const, "none" as const, "two" as const),
    readingMode,
  })
  .map((settings) => ({ ...DEFAULT_READER_SETTINGS, ...settings, typographyMode: "preset" }));

/** Presets or exact numbers. */
export const readerSettings: fc.Arbitrary<ReaderSettings> = fc.oneof(
  { weight: 2, arbitrary: presetSettings },
  {
    weight: 1,
    arbitrary: fc
      .tuple(presetSettings, customTypography)
      .map(([settings, custom]) => ({ ...settings, typographyMode: "custom" as const, customTypography: custom })),
  },
);

/** From a small phone to a wide external display. */
export const readerWindow = fc.record({
  width: fc.integer({ min: 320, max: 3440 }),
  height: fc.integer({ min: 480, max: 1600 }),
});

/** Syllables of scripts books are written in; `spaced` says whether words are set apart. */
export const SCRIPTS = {
  latin: { syllables: ["ka", "ro", "the", "mi", "sen", "lu", "a", "tion", "ver", "pé"], spaced: true },
  cyrillic: { syllables: ["ка", "ро", "что", "ми", "лю", "в", "ние", "пре"], spaced: true },
  greek: { syllables: ["κα", "ρο", "του", "μι", "λό", "ο", "σις"], spaced: true },
  han: { syllables: "这是一本中文书我们在阅读时使用自己喜欢的字体".split(""), spaced: false },
  japanese: {
    syllables: ["これは", "日本語の", "本を", "読み", "ながら", "自分の", "フォント", "です"],
    spaced: false,
  },
  korean: { syllables: "이책은한국어로쓰여있습니다우리는좋아하는글꼴".split(""), spaced: true },
  arabic: { syllables: "هذاكتابعربينقرأهبالخطالذي".split(""), spaced: true },
  // Whole words: a vowel or tone mark alone is not a letter, and stands on nothing.
  thai: { syllables: ["นี่", "คือ", "หนังสือ", "ภาษา", "ไทย", "เรา", "อ่าน", "ด้วย"], spaced: false },
} as const satisfies Record<string, { syllables: readonly string[]; spaced: boolean }>;

export type Script = keyof typeof SCRIPTS;
export const script = keyOf(SCRIPTS);
export const isAlphabet = (name: Script) => name === "latin" || name === "cyrillic" || name === "greek";

/** Running text of one script, about `letters` long: a random passage, over and over. */
export function writing(name: Script, letters: fc.Arbitrary<number>): fc.Arbitrary<string> {
  const { syllables, spaced } = SCRIPTS[name];
  const word = fc.array(fc.constantFrom(...syllables), { minLength: 1, maxLength: 5 }).map((parts) => parts.join(""));
  const passage = fc
    .array(fc.tuple(word, fc.nat(9)), { minLength: 1, maxLength: 24 })
    .map((words) =>
      words.map(([text, stop]) => text + (spaced ? (stop === 0 ? ". " : " ") : stop === 0 ? "，" : "")).join(""),
    );
  return fc.tuple(passage, letters).map(([text, length]) => {
    const written = text.match(/\p{Letter}/gu)?.length ?? 1;
    return text
      .repeat(Math.ceil(length / written))
      .slice(0, Math.ceil((length * text.length) / written))
      .trim();
  });
}

/** How many cases a run tries, and the seed that replays a failed one. */
export const typographyRuns = (cases: number, env: { cases?: string; seed?: string } = {}) => ({
  numRuns: env.cases ? Number(env.cases) : cases,
  ...(env.seed ? { seed: Number(env.seed) } : {}),
});
