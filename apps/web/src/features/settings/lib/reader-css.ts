import type { CSSProperties } from "react";
import {
  curatedFontId,
  customTypographyFromPresets,
  interfaceIsAlphabetic,
  interfaceLanguage,
  READER_ALPHABETIC_LINE_HEIGHT,
  READER_CUSTOM_PADDING_REM,
  READER_FONT_SIZE_REM,
  READER_FONT_WEIGHTS,
  READER_LINE_HEIGHT,
  READER_PAGE_MARGINS,
  READER_PARAGRAPH_SPACING_EM,
  readerLineHeight,
  resolveReaderFontWeight,
  isPluginFont,
  isUserFont,
  systemFontFamily,
  userFontId,
  type ReaderFontFamily,
  type ReaderFontWeight,
  type ReaderSettings,
  type ReaderTextAlign,
  type ReadingMode,
} from "./reader-settings";
import { curatedFallback, getCuratedFont, type CuratedFontKind } from "./curated-fonts";
import { hanPunctuation } from "./han-punctuation";
import type { ReaderPalette } from "./reader-theme";
import { INLINE_FOOTNOTE_SELECTOR } from "@/services/inline-footnote";

// Trailing fallbacks after a user-picked system family, so a missing glyph (or a
// font that was later uninstalled) lands on a readable default.
const SYSTEM_FONT_FALLBACK = "ui-sans-serif, system-ui, sans-serif";
const DEFAULT_FONT_STACK = `ui-sans-serif, system-ui, ${SYSTEM_FONT_FALLBACK}`;

/** Strip characters that could break out of the `font-family` declaration. */
function sanitizeFamily(family: string): string {
  // A line break ends a CSS string where it stands, quotes or not.
  return family.replace(/["\\;{}<>\p{Cc}]/gu, "").trim();
}

/**
 * What a `plugin:` font selection resolves through: the registered
 * contribution's family and fallback kind. Callers look it up in the plugin
 * font registry; null/undefined (plugin missing) falls back to the default
 * stack.
 */
export type PluginFontStackSource = {
  family: string;
  kind?: CuratedFontKind;
};

/**
 * Resolve a stored font selection to a CSS `font-family` stack. Every family
 * is quoted and sanitized — the value is interpolated into a stylesheet we
 * inject into the foliate iframe, so it must not be able to break out of the
 * declaration. (Whether the webfont is actually loaded is the loader's
 * concern; this only names it.)
 */
export function resolveReaderFontStack(
  fontFamily: ReaderFontFamily,
  pluginFont?: PluginFontStackSource | null,
): string {
  const curatedId = curatedFontId(fontFamily);
  if (curatedId) {
    const font = getCuratedFont(curatedId);
    if (font) {
      const safe = sanitizeFamily(font.family);
      if (safe) return `"${safe}", ${curatedFallback(font.kind)}`;
    }
    return DEFAULT_FONT_STACK;
  }
  if (isPluginFont(fontFamily)) {
    const safe = pluginFont ? sanitizeFamily(pluginFont.family) : "";
    if (safe) return `"${safe}", ${curatedFallback(pluginFont?.kind ?? "serif")}`;
    return DEFAULT_FONT_STACK;
  }
  // Imported fonts resolve through a generated family name (`ra-user-<sha>`)
  // so an imported "Inter" never shadows the curated/system Inter. The
  // @font-face behind the name comes from `userFontFaceCss` — a font whose
  // registry row or bytes are absent simply falls through to the fallback.
  const importedId = userFontId(fontFamily);
  if (importedId && isUserFont(fontFamily)) {
    return `"ra-user-${importedId}", ${SYSTEM_FONT_FALLBACK}`;
  }
  const family = systemFontFamily(fontFamily);
  if (family) {
    const safe = sanitizeFamily(family);
    if (safe) return `"${safe}", ${SYSTEM_FONT_FALLBACK}`;
  }
  return DEFAULT_FONT_STACK;
}

/** Download the actual body face plus regular and the publisher's bold face. */
export function readerFontWeightsNeeded(fontWeight: ReaderFontWeight, fontFamily?: ReaderFontFamily): number[] {
  const weight = READER_FONT_WEIGHTS[resolveReaderFontWeight(fontWeight, fontFamily)];
  return [...new Set([weight, 400, 700])].sort((a, b) => a - b);
}

const REM_PX = 16;

// The measure of a page whose lines fill it ("narrow" margins, exact margins):
// a readable floor. It has no ceiling: a reader who asks for the whole window gets it.
const FILL_MIN_REM = 32;

/** The most of a spread's width an exact margin may take on each side: its two
 *  pages pay for it three times over, and past this nothing is left for text. */
export const SPREAD_MAX_OUTER_FRACTION = 0.25;

/** The settings fields typography resolution reads — preset tiers or the
 * custom numbers behind `typographyMode`. */
export type ReaderTypographySettings = Pick<
  ReaderSettings,
  | "fontSize"
  | "lineSpacing"
  | "paragraphSpacing"
  | "pageMargins"
  | "textIndent"
  | "readingMode"
  | "typographyMode"
  | "customTypography"
>;

export type ResolvedReaderTypography = {
  /** CSS font-size for the body rule (`rem` preset, `px` custom). */
  fontSize: string;
  fontSizeRem: number;
  lineHeight: string;
  /** The line height of a document in an alphabet; exact numbers are the same for every script. */
  alphabeticLineHeight: string;
  /** CSS margin-bottom for paragraphs, in the text's own size. */
  paragraphSpacing: string;
  /** CSS text-indent, or null to leave the publisher's alone. */
  textIndent: string | null;
  margins: {
    /** The longest line in the text's own size; null lets it fill the page. */
    measureEm: number | null;
    gap: string;
    horizontalPadding: string;
    spreadGap: string;
    spreadHorizontalPadding: string;
    /**
     * The requested outer side margin as a reader-width fraction — custom
     * mode only; presets carry `null` and keep their tuned gap strings.
     * Measured against the real paginator: the visible outer margin lands at
     * `g` of the width in paginated flow and `g / (1 - g)` in scrolled flow
     * (the gap attribute becomes half-gap columns at the outer edges plus a
     * scaled column gap inside the frame), plus the body padding below — so
     * `readerLayoutSpacing` writes `g = p` for paginated and `g = p/(1 + p)`
     * for scroll. The 0.75rem/0.25rem padding is a small floor on top of `p`
     * so `0%` never touches the window chrome.
     */
    outerFraction: number | null;
  };
};

/**
 * The single place preset tiers and custom numbers become CSS values. Every
 * consumer — the injected stylesheet, the paginator layout attributes, the
 * settings preview and content typography — resolves through here so the two
 * modes can never drift apart.
 */
export function resolveReaderTypography(settings: ReaderTypographySettings): ResolvedReaderTypography {
  if (settings.typographyMode === "custom") {
    const custom = settings.customTypography ?? customTypographyFromPresets(settings);
    return {
      fontSize: `${custom.fontSizePx}px`,
      fontSizeRem: custom.fontSizePx / 16,
      lineHeight: String(custom.lineHeight),
      alphabeticLineHeight: String(custom.lineHeight),
      paragraphSpacing: `${custom.paragraphSpacingEm}em`,
      textIndent: custom.textIndentEm === null ? null : `${custom.textIndentEm}em`,
      margins: {
        measureEm: null,
        gap: `${custom.pageMarginPercent}%`,
        spreadGap: `${custom.pageMarginPercent}%`,
        horizontalPadding: `${READER_CUSTOM_PADDING_REM.page}rem`,
        spreadHorizontalPadding: `${READER_CUSTOM_PADDING_REM.spread}rem`,
        outerFraction: custom.pageMarginPercent / 100,
      },
    };
  }
  const preset = READER_PAGE_MARGINS[settings.pageMargins];
  return {
    fontSize: READER_FONT_SIZE_REM[settings.fontSize],
    fontSizeRem: Number.parseFloat(READER_FONT_SIZE_REM[settings.fontSize]),
    lineHeight: READER_LINE_HEIGHT[settings.lineSpacing],
    alphabeticLineHeight: READER_ALPHABETIC_LINE_HEIGHT[settings.lineSpacing],
    paragraphSpacing: READER_PARAGRAPH_SPACING_EM[settings.paragraphSpacing],
    textIndent: { book: null, none: "0", two: "2em" }[settings.textIndent],
    margins: {
      measureEm: preset.measureEm,
      gap: `${preset.gapPercent}%`,
      horizontalPadding: `${preset.paddingRem}rem`,
      spreadGap: `${preset.spread.gapPercent}%`,
      spreadHorizontalPadding: `${preset.spread.paddingRem}rem`,
      outerFraction: null,
    },
  };
}

/**
 * The numeric rem behind the resolved reading size. Exposed so the app's
 * content typography can scale off the book's size when it follows it — see
 * `content-typography.ts`.
 */
export function readerFontSizeRem(settings: ReaderTypographySettings): number {
  return resolveReaderTypography(settings).fontSizeRem;
}

/** Map a reading mode to the foliate renderer's `flow` + column attributes. */
export function layoutForReadingMode(mode: ReadingMode): {
  flow: "scrolled" | "paginated";
  maxColumnCount: number;
} {
  switch (mode) {
    case "paginated-single":
      return { flow: "paginated", maxColumnCount: 1 };
    case "paginated-double":
      return { flow: "paginated", maxColumnCount: 2 };
    case "scroll":
    default:
      return { flow: "scrolled", maxColumnCount: 1 };
  }
}

/**
 * Keep the paginator's outer spacing and injected body padding in sync.
 * `columns` is how many the page shows: an upright window shows a spread's text in one.
 */
export function readerLayoutSpacing(
  settings: ReaderTypographySettings,
  mode: ReadingMode,
  columns = layoutForReadingMode(mode).maxColumnCount,
) {
  const resolved = resolveReaderTypography(settings).margins;
  const spread = mode === "paginated-double";
  const horizontalPadding = spread ? resolved.spreadHorizontalPadding : resolved.horizontalPadding;
  // Custom mode asks for an outer side margin of p·width. The paginator turns
  // its gap attribute into half-gap columns at the outer edges plus a scaled
  // inner column gap, so the visible margin lands at g·W paginated and
  // g/(1−g)·W scrolled — scroll gets the inverse fraction of the request.
  const gap =
    resolved.outerFraction === null
      ? spread
        ? resolved.spreadGap
        : resolved.gap
      : mode === "scroll"
        ? `${(resolved.outerFraction / (1 + resolved.outerFraction)) * 100}%`
        : `${(columns === 2 ? Math.min(resolved.outerFraction, SPREAD_MAX_OUTER_FRACTION) : resolved.outerFraction) * 100}%`;
  return {
    gap,
    margin: spread ? "20px" : "48px",
    /** Before the first line, at both ends of every line, and after the last. */
    bodyPadding: spread
      ? { start: "1rem", inline: horizontalPadding, end: "1.5rem" }
      : { start: "2rem", inline: horizontalPadding, end: "4rem" },
  };
}

/**
 * What stands beside the text of a page: content as wide as the text itself,
 * such as a translation, or small notes in a margin kept for them.
 */
export type ReaderSide = "beside" | "margin";

/** Between the text and what stands beside it, in the text's size. */
const SIDE_GAP_EM = 2;
/** The margin kept for notes, the gap before them included. */
const SIDE_MARGIN_EM = 13;
/** The shortest lines worth reading: narrower than this, nothing stands beside them. */
const SIDE_LEAST_LINE_EM = { beside: 16, margin: 20 } as const;

/** How wide the text and what stands beside it are together, in the text's size. */
const withSideEm = (lineEm: number, side: ReaderSide | null) =>
  side === "beside" ? 2 * lineEm + SIDE_GAP_EM : side === "margin" ? lineEm + SIDE_MARGIN_EM : lineEm;

/** The share of a page's width the paginator leaves between its columns, and
 *  half of it at each side: its gap attribute, scaled up (see `#beforeRender`). */
const columnGapShare = (gap: string) => {
  const g = Number.parseFloat(gap) / 100;
  return g / (1 - g);
};

/** The width (px) of a body whose lines come out at the measure: the text and
 *  its padding. Null where the text has no measure and fills the page. */
function measuredBodyPx(
  settings: ReaderTypographySettings,
  mode: ReadingMode,
  side: ReaderSide | null = null,
): number | null {
  const { fontSizeRem, margins } = resolveReaderTypography(settings);
  if (margins.measureEm === null) return null;
  const padding = mode === "paginated-double" ? margins.spreadHorizontalPadding : margins.horizontalPadding;
  return (withSideEm(margins.measureEm, side) * fontSizeRem + 2 * Number.parseFloat(padding)) * REM_PX;
}

/**
 * What a page's only column has to be given (px) for its lines to come out at
 * the measure: the body, and in pages the column's gap.
 */
function measuredColumnPx(
  settings: ReaderTypographySettings,
  mode: ReadingMode,
  gap: string,
  side: ReaderSide | null = null,
): number | null {
  const body = measuredBodyPx(settings, mode, side);
  if (body === null) return null;
  // A scrolled column has no gap of its own; the page keeps it clear outside.
  const gapShare = mode === "scroll" ? 0 : columnGapShare(gap);
  // Rounded up: a fraction of a pixel short costs a line its last character.
  return Math.ceil(body / (1 - gapShare));
}

/**
 * How far the text starts from the page's side edges, as CSS lengths against
 * the reader's width, for what is set in line with it (the header and footer
 * strips). It adds up what the paginator and the injected stylesheet do: the
 * gap or the safe area, whichever is wider; on a page wider than its text,
 * half of what the centered column leaves over, or a third of what the two
 * pages of a spread do; and the body's own padding. An upright page shows a
 * spread's text in one column.
 */
export function readerTextMargins(
  settings: ReaderTypographySettings,
  mode: ReadingMode,
  portrait: boolean,
  shown: { side: ReaderSide | null; columns: number } | null = null,
) {
  const { horizontalPadding, spreadHorizontalPadding } = resolveReaderTypography(settings).margins;
  const spread = mode === "paginated-double";
  const side = shown?.side ?? null;
  const columns = shown?.columns ?? (spread && !portrait ? 2 : 1);
  const { gap } = readerLayoutSpacing(settings, mode, columns);
  const body = measuredBodyPx(settings, mode, side);
  const column = measuredColumnPx(settings, mode, gap, side);
  const page = column === null ? "100%" : `min(100%, ${column}px)`;
  const inner = mode === "scroll" ? 0 : Number((columnGapShare(gap) / 2).toFixed(5));
  const centered = `(100% - ${page}) / 2${inner ? ` + ${page} * ${inner}` : ""}`;
  const left = columns === 2 && body !== null ? `(100% - ${2 * body}px) / 3` : centered;
  // Scrolled text is kept clear by the whole of the scaled gap.
  const least = mode === "scroll" ? `${Number((columnGapShare(gap) * 100).toFixed(3))}%` : gap;
  const edge = (safe: string) =>
    `calc(max(${least}, ${safe}, ${left}) + ${spread ? spreadHorizontalPadding : horizontalPadding})`;
  return { left: edge("var(--ra-safe-left)"), right: edge("var(--ra-safe-right)") };
}

/**
 * The paginator's layout attributes for a reader this wide, showing this many
 * columns. Lines follow the text size, not the window (see
 * `READER_PAGE_MARGINS`); these say where the rest of the window goes.
 *
 * `max-inline-size` caps each column, and the paginator writes it onto the body
 * with inline `!important`, so no stylesheet of ours can set the width. It
 * centers what it caps, which is right for one column. Capping the two pages of
 * a spread would push them together and leave all the room outside, so there the
 * gap takes it: the paginator keeps the same gap left, right and between, and
 * the margins of a spread come out even.
 *
 * The cap is never more than a column's share of the page: foliate derives the
 * column count from it (`ceil(container / measure)`, at most max-column-count),
 * and a larger value would collapse a spread to a single column.
 *
 * Vertical text has its lines down the page, so what caps them is the window's
 * height. Which way a book's text runs is known only once a section is loaded:
 * the paginator is told both, and takes `max-vertical-inline-size` for that.
 *
 * What stands beside the text (`side`) takes its room from the same page.
 */
export function readerLayoutAttributes(
  settings: ReaderTypographySettings,
  mode: ReadingMode,
  widthPx: number,
  columns: number,
  heightPx: number,
  { side = null, verticalSide = null }: { side?: ReaderSide | null; verticalSide?: ReaderSide | null } = {},
) {
  const { gap: leastGap, margin } = readerLayoutSpacing(settings, mode, columns);
  const share = widthPx / Math.max(1, columns);
  const body = measuredBodyPx(settings, mode, side);
  const capped = (gap: string, room: number, beside: ReaderSide | null) =>
    Math.min(measuredColumnPx(settings, mode, gap, beside) ?? room, room);
  const attributes = (gap: string, maxInlineSize: number) => ({
    gap,
    margin,
    "max-inline-size": `${Math.round(maxInlineSize)}px`,
    "max-vertical-inline-size": `${Math.round(capped(gap, heightPx, verticalSide))}px`,
  });
  if (columns === 2 && body !== null) {
    const even = ((1 - (2 * body) / widthPx) / 3) * 100;
    // Rounded down: a fraction of a pixel short costs a line its last character.
    const gap = Math.max(Number.parseFloat(leastGap), Math.floor(even * 1000) / 1000);
    return attributes(`${gap}%`, share);
  }
  if (body !== null) return attributes(leastGap, capped(leastGap, share, side));
  const filled = Math.max(FILL_MIN_REM * REM_PX, share);
  return attributes(leastGap, Math.min(filled, widthPx));
}

/** How a reader of this size shows its pages, with what is wanted beside the text. */
export type ReaderPageLayout = {
  /** How many columns of the book are on screen at once. */
  columns: number;
  /** What there is room for beside the text; null where it goes under it. */
  side: ReaderSide | null;
  /** The same for text that runs down the page, whose lines are as long as the page is high. */
  verticalSide: ReaderSide | null;
  /** The paginator's layout attributes. */
  attributes: Record<string, string>;
};

/**
 * The layout of a reader's pages. Two columns that belong together take a
 * whole page each time, so a spread becomes one page of them; notes in the
 * margin keep the spread while both of its pages have the room.
 */
export function readerPageLayout(
  settings: ReaderTypographySettings,
  mode: ReadingMode,
  widthPx: number,
  heightPx: number,
  wanted: ReaderSide | null = null,
): ReaderPageLayout {
  const { maxColumnCount } = layoutForReadingMode(mode);
  // foliate renders a single column in portrait containers regardless of
  // max-column-count, so size the measure for the columns that will actually
  // show: halving it in portrait would just shrink the one column.
  const shown = widthPx > heightPx ? maxColumnCount : 1;
  const { fontSizeRem, margins } = resolveReaderTypography(settings);
  const fits = (roomPx: number, columns: number) => {
    if (!wanted) return false;
    const { gap } = readerLayoutSpacing(settings, mode, columns);
    const padding = mode === "paginated-double" ? margins.spreadHorizontalPadding : margins.horizontalPadding;
    const body = (roomPx / columns) * (1 - columnGapShare(gap)) - 2 * Number.parseFloat(padding) * REM_PX;
    return body >= withSideEm(SIDE_LEAST_LINE_EM[wanted], wanted) * fontSizeRem * REM_PX;
  };
  const spread = shown === 1 || (wanted === "margin" && fits(widthPx, shown));
  const side = fits(widthPx, spread ? shown : 1) ? wanted : null;
  const columns = side && !spread ? 1 : shown;
  const verticalSide = fits(heightPx, 1) ? wanted : null;
  return {
    columns,
    side,
    verticalSide,
    attributes: {
      "max-column-count": String(side ? columns : maxColumnCount),
      ...readerLayoutAttributes(settings, mode, widthPx, columns, heightPx, { side, verticalSide }),
    },
  };
}

/**
 * Where a plugin's content stands among the text (features/reader/lib/page-content-*).
 * The document carries what it shows: `data-ra-side` with content beside the
 * text, `data-ra-above` with words over other words. Beside the text means
 * floated out of its block into the padding the body keeps at the end of the
 * lines, so each note starts level with its paragraph on any page it runs to.
 */
function pageContentCss(settings: ReaderTypographySettings, inlinePadding: string, fontSize: string): string {
  const em = (size: number) => `calc(${fontSize} * ${size})`;
  const lineHeight = (own: string) => Math.max(Number.parseFloat(own) || 0, ABOVE_LINE_HEIGHT);
  const { lineHeight: own, alphabeticLineHeight } = resolveReaderTypography(settings);
  return `
    foliate-inset {
      display: block !important;
      position: static !important;
      float: none;
      inline-size: auto;
      margin: 0 !important;
      margin-block: 0.3em 0.1em !important;
      padding: 0 !important;
      border: none !important;
      background: none !important;
      text-indent: 0 !important;
      /* A centred title has its translation centred too. */
      text-align: inherit !important;
      font-size: 1em !important;
      font-weight: 400 !important;
      font-style: normal !important;
      letter-spacing: normal !important;
      text-transform: none !important;
      -webkit-user-select: none;
      user-select: none;
    }

    /* What is said about a text is seldom in its language. Chinese under English
       is broken and spaced as Chinese is, and the other way round. */
    foliate-inset:not([data-ra-alphabetic]) {
      text-autospace: normal;
      hyphens: manual;
    }

    :where(p, li, dd, blockquote) foliate-inset:not([data-ra-alphabetic]) {
      text-wrap: wrap;
    }

    :where(p, li, dd, blockquote) foliate-inset[data-ra-alphabetic] {
      text-wrap: pretty;
    }

    html[data-ra-side="beside"] body {
      padding-inline-end: calc(50% + ${em(SIDE_GAP_EM / 2)}) !important;
    }

    html[data-ra-side="margin"] body {
      padding-inline-end: calc(${inlinePadding} + ${em(SIDE_MARGIN_EM)}) !important;
    }

    foliate-inset[data-ra-place="beside"],
    foliate-inset[data-ra-place="margin"] {
      float: right;
      clear: right;
      margin: 0 !important;
      /* With the margin at its other side this takes no room at all: the lines keep their length. */
      margin-inline-start: calc(${em(SIDE_GAP_EM)} + var(--ra-indent-end, 0em)) !important;
    }

    [dir="rtl"] foliate-inset[data-ra-place="beside"],
    [dir="rtl"] foliate-inset[data-ra-place="margin"] {
      float: left;
      clear: left;
    }

    /* An indented block has its note indented alike: the second column repeats the first. */
    foliate-inset[data-ra-place="beside"] {
      inline-size: 100%;
      margin-inline-start: calc(${em(SIDE_GAP_EM)} + var(--ra-indent-end, 0em) + var(--ra-indent-start, 0em)) !important;
      margin-inline-end: calc(-100% - ${em(SIDE_GAP_EM)} - var(--ra-indent-end, 0em) - var(--ra-indent-start, 0em)) !important;
    }

    foliate-inset[data-ra-place="margin"] {
      text-align: start !important;
      inline-size: ${em(SIDE_MARGIN_EM - SIDE_GAP_EM)};
      margin-inline-end: calc(${em(-SIDE_MARGIN_EM)} - var(--ra-indent-end, 0em)) !important;
      margin-block-end: 0.6em !important;
    }

    /* The next paragraph starts below the longer of the two. */
    html[data-ra-side="beside"] [data-ra-noted]::after {
      content: "";
      display: block;
      clear: both;
    }

    html[data-ra-above] body {
      line-height: ${lineHeight(own)} !important;
    }

    html[data-ra-above][data-ra-alphabetic] body {
      line-height: ${lineHeight(alphabeticLineHeight)} !important;
    }
`;
}

/** Lines far enough apart for a word set small above another. */
const ABOVE_LINE_HEIGHT = 2.1;

/**
 * Wraps rules that carry a choice the reader made against the book.
 *
 * `!important` alone does not settle those: publishers ship
 * `#content * { text-indent: 0 !important }` (every O'Reilly export does), and
 * an ID out-ranks any selector used here, so the control would move and the
 * page would not. Among `!important` declarations a layered one beats an
 * unlayered one whatever their specificity, which is exactly the claim an
 * explicit choice has. The rest of this sheet stays unlayered on purpose: its
 * own exceptions win by source order, which a layer would overrule.
 */
function readerChoiceCss(rules: string): string {
  return `
    @layer readaware-reader-choice {${rules}    }
`;
}

/**
 * Alignment rules for a preset.
 *
 * `book` emits nothing at all. Every other declaration in this sheet exists
 * to beat the publisher; this one deliberately yields to them, because the
 * right alignment depends on the script (justified CJK is correct, justified
 * unhyphenated English is not) and the publisher's stylesheet is the closest
 * thing to a statement of which script the book is set in.
 *
 * The forced presets reach `p, li, dd, blockquote` rather than every element,
 * so headings keep the alignment the publisher gave them — a centered chapter
 * title stays centered — and table cells and figcaptions keep the rules
 * further down this sheet.
 *
 * That protection is by tag, not by intent, so it is only as good as the
 * book's markup: a publisher who centers a caption as `<p class="Caption">`
 * (Atomic Habits does) gets it flattened along with the prose. Forcing an
 * alignment means overriding the book, and there is no selector for "the
 * author meant this one." The default exists so nobody pays that cost
 * without asking for it.
 */
function textAlignCss(align: ReaderTextAlign): string {
  if (align === "book") return "";
  return readerChoiceCss(`
      body,
      body :where(p, li, dd, blockquote) {
        text-align: ${align} !important;
      }
`);
}

/**
 * First-line indent rules, or nothing at all.
 *
 * `book` — the resolved `null` — emits no rule and lets the publisher decide.
 * That restraint is deliberate, for the same reason as alignment: publishers
 * use text-indent for paragraph rhythm AND for negative hanging indents on
 * notes and verse, so a blanket `p { text-indent }` flattens every hanging
 * indent in the book. Forcing an indent means paying that cost, so it exists
 * only as an explicit user choice (`none`/`two`, or a custom em value).
 */
function textIndentCss(indent: string | null): string {
  if (indent === null) return "";
  return readerChoiceCss(`
      body :where(p) {
        text-indent: ${indent} !important;
      }
`);
}

/**
 * Everything registry-dependent a reader stylesheet needs, resolved by the
 * caller: the palette behind the (possibly plugin-contributed) theme, the
 * `@font-face` rules of the font chosen (empty for a system font), and the
 * registered plugin font behind a `plugin:` font selection.
 */
export type ReaderContentAssets = {
  palette: ReaderPalette;
  fontFaceCss?: string;
  pluginFont?: PluginFontStackSource | null;
  /** What evens the font out with the others (see `readerFontSizeAdjust`). */
  fontSizeAdjust?: number | null;
  /** Motion is off (setting, e-ink mode or OS): stop the book's own
   *  animations, transitions and smooth scrolling, as the app stylesheet
   *  does outside the frame. */
  reducedMotion?: boolean;
};

/** Between justified words the white can only grow, so long words may break. */
const HYPHENATION_CSS = `
      hyphens: auto;
      -webkit-hyphenate-limit-before: 3;
      -webkit-hyphenate-limit-after: 3;
      hyphenate-limit-chars: 6 3 3;`;

const REDUCED_MOTION_CONTENT_CSS = `
    html, *, *::before, *::after {
      animation: none !important;
      transition: none !important;
      scroll-behavior: auto !important;
    }
`;

/**
 * Our lengths, for a book's document. There `rem` is the publisher's: books
 * made from web pages set the root to 10px, and what was a 17px text to the
 * reader would be 10.6px on the page.
 */
const inBookPx = (lengths: string) =>
  lengths.replace(/(\d*\.?\d+)rem\b/g, (_, rem: string) => `${Number.parseFloat(rem) * REM_PX}px`);

/**
 * A block's margins along the text, whichever way it runs: before and after it,
 * and at the ends of its lines. Longhands, since an old WebView knows no
 * `margin-block`.
 */
const flowMargins = (before: string, after: string, ends = "0") =>
  Object.entries({ "block-start": before, "block-end": after, "inline-start": ends, "inline-end": ends })
    .map(([side, size]) => `margin-${side}: ${size} !important;`)
    .join(" ");

/** The two stylesheets a book's page is set with, as the engine takes them (`setStyles`). */
export type ReaderStyles = { fontFaces: string; rules: string };

/**
 * What the foliate section iframes are styled with. The `@font-face` rules
 * (see `curated-font-loader` / `plugin-theme`) are a stylesheet of their own:
 * a document whose stylesheet is rewritten loads every face in it again, so
 * beside the colors they would be loaded anew for each theme tried, the text
 * standing in the fallback font meanwhile, and for good if a face's address
 * no longer answers.
 */
export function buildReaderStyles(settings: ReaderSettings, assets: ReaderContentAssets): ReaderStyles {
  return {
    fontFaces: `${assets.fontFaceCss ?? ""}${hanPunctuation(settings.fontFamily)?.css ?? ""}`,
    rules: buildReaderContentCss(settings, assets),
  };
}

/** The rules a book's page is set by, without the faces they name (see `buildReaderStyles`). */
export function buildReaderContentCss(settings: ReaderSettings, assets: ReaderContentAssets): string {
  const fontFamily = resolveReaderFontStack(settings.fontFamily, assets.pluginFont);
  const typography = resolveReaderTypography(settings);
  const fontSize = inBookPx(typography.fontSize);
  const fontWeight = READER_FONT_WEIGHTS[resolveReaderFontWeight(settings.fontWeight, settings.fontFamily)];
  const lineHeight = typography.lineHeight;
  const paragraphSpacing = typography.paragraphSpacing;
  const { bodyPadding } = readerLayoutSpacing(settings, settings.readingMode);
  const theme = assets.palette;
  const punctuation = hanPunctuation(settings.fontFamily);
  // Headings and their spacing are set against the text size, so the page keeps
  // its proportions at every step. Against the body's size rather than `em`:
  // a publisher's own size on a wrapper would compound with ours.
  const scaled = (ratio: number) => `calc(${fontSize} * ${ratio})`;

  // Must lead the sheet: @namespace is only honored before style rules (after
  // @charset / @import), and the footnote rules below select on the namespaced
  // `epub:type` attribute. A *prefixed* namespace leaves plain type selectors
  // (body, p, …) matching every namespace, as they do today.
  return `
    @namespace epub url("http://www.idpf.org/2007/ops");
    html {
      background: ${theme.background ? "transparent" : theme.bg} !important;
      /* As the app around the page, so the same face at the same weight looks
         the same in both: a book's document inherits nothing from the app's. */
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
    }

    body {
      box-sizing: border-box !important;
      /* The lines are as long as the reader has them, not as a page was wide. */
      width: auto !important;
      min-width: 0 !important;
      /* Along the text, whichever way it runs. */
      padding-block-start: ${inBookPx(bodyPadding.start)} !important;
      padding-block-end: ${inBookPx(bodyPadding.end)} !important;
      padding-inline-start: ${inBookPx(bodyPadding.inline)} !important;
      padding-inline-end: ${inBookPx(bodyPadding.inline)} !important;
      color: ${theme.text} !important;
      background: ${theme.background ? "transparent" : theme.bg} !important;
      font-family: ${fontFamily} !important;
      font-size: ${fontSize} !important;
      font-weight: ${fontWeight} !important;
      line-height: ${lineHeight} !important;
    }

    /* The document pass marks text in an alphabet (markReaderScript). */
    html[data-ra-alphabetic] body {
      line-height: ${typography.alphabeticLineHeight} !important;${
        assets.fontSizeAdjust ? `\n      font-size-adjust: ${assets.fontSizeAdjust};` : ""
      }
    }

    /* A quarter of a character's worth of air where Chinese meets Latin
       letters or figures. A space the text already has there is left alone. */
    html:not([data-ra-alphabetic]) body {
      text-autospace: normal;
    }

    /* Lines are broken for the paragraph, not one at a time, so none ends on a
       line of a single word. Chinese and Japanese break between any two
       characters: there it would only leave every line short of the margin. */
    :where(html[data-ra-alphabetic] body) :where(p, li, dd, blockquote) {
      text-wrap: pretty;
    }

    /* A heading's lines come out about as long as each other. */
    :where(h1, h2, h3, h4, h5, h6, figcaption) {
      text-wrap: balance;
    }

    /* A page neither starts nor ends on one line of a paragraph, and a heading
       stays with what it heads. */
    p,
    li,
    dd {
      orphans: 2 !important;
      widows: 2 !important;
    }

    h1,
    h2,
    h3,
    h4,
    h5,
    h6 {
      break-after: avoid !important;
      break-inside: avoid !important;
    }

    /* Empty paragraphs in a row that each ask for a page of their own are as
       many blank pages. One is enough to leave. */
    :where(p, div):where(:empty) + :where(p, div):where(:empty) {
      break-before: auto !important;
      break-after: auto !important;
    }

    /* The document pass marks a book set justified (markReaderJustified). */
    :where(html[data-ra-alphabetic][data-ra-justified] body) :where(p, li, dd, blockquote) {${HYPHENATION_CSS}
    }
${textAlignCss(settings.textAlign)}${textIndentCss(typography.textIndent)}
    ${
      fontWeight > 700
        ? `
    /* Heavy body presets must not make semantic emphasis lighter than prose. */
    body :where(b, strong, h1, h2, h3, h4, h5, h6) {
      font-weight: ${fontWeight} !important;
    }
    `
        : ""
    }
    /* Publisher stylesheets routinely declare font-family directly on p / h1 /
       div / classes (often naming an embedded font), which beats inheritance
       from body — so the picked font must be forced onto every element, not
       just the root. :where() keeps specificity at the bare "body" level so
       the monospace and MathML exceptions below can still win by source order.
       (foliate appends this sheet after the publisher's, so equal-specificity
       !important conflicts also resolve our way.) */
    body :where(*) {
      font-family: ${fontFamily} !important;
    }
    ${
      punctuation
        ? `
    /* The document pass marks Chinese text (markReaderScript). */
    :where(html[data-ra-han]) body,
    :where(html[data-ra-han]) body :where(*),
    body foliate-inset[data-ra-han] {
      font-family: "${punctuation.family}", ${fontFamily} !important;
    }
    body foliate-inset[data-ra-alphabetic] {
      font-family: ${fontFamily} !important;
    }
    `
        : ""
    }

    /* Same story for color, and it is the one that breaks a book outright:
       calibre-converted EPUBs pin near-black on the span class that wraps
       every paragraph (".calibre_1 { color: rgb(23,23,23) }"), which beats
       body inheritance and leaves the whole book invisible on a dark page.
       Backgrounds go with it — a publisher's opaque white box under
       now-light text would just move the invisibility, and any box we do
       want (code, pre) is re-established by the later rules below.

       The cost is real: author-chosen text colors are flattened to the theme.
       That is the trade a page-color setting implies — the reader's palette
       decides contrast, not the publisher's.

       line-height joins them because a publisher's "p { line-height: 1.2em }"
       (Le Grand Meaulnes) makes the line-spacing setting inert — the body
       value changes and not one paragraph moves. font-size and font-weight
       deliberately do NOT: publishers express those relatively (em) or
       semantically (.bold), so flattening them would erase the book's
       emphasis. Overly small reading text gets a targeted floor below. The heading and pre
       line-heights below still win — same specificity, later in the sheet.

       text-align is not here either, but for the opposite reason: it is a
       user setting now, and its default defers to the book. See
       textAlignCss above. */
    body :where(*) {
      color: inherit !important;
      background-color: transparent !important;
      line-height: inherit !important;
    }

    /* MathML draws from the UA's math font; forcing a text face breaks
       formula rendering, so revert the override inside math subtrees. */
    math,
    math :where(*) {
      font-family: revert !important;
      font-size-adjust: none;
    }

    body > * {
      max-width: 100% !important;
    }

    /* The document pass marks actual reading text below this floor, including
       publisher spans used for quotes/notes without semantic markup. */
    body [data-ra-small-text] {
      font-size: calc(${fontSize} * 0.85) !important;
    }

    /* The document pass marks what hangs its first line out of a margin we
       took away (markReaderHangingLines), with the room that line needs. */
    body [data-ra-hang=""] {
      margin-inline-start: var(--ra-hang) !important;
    }

    body [data-ra-hang="flush"] {
      text-indent: 0 !important;
    }

    /* Converted books sometimes enlarge a superscript to compensate for a
       tiny parent, then shrink/enlarge its descendants again. Keep it relative
       to the corrected text, without touching SVG or MathML typography. */
    body :where(sup, sub):not(:where(svg *, math *)) {
      font-size: 0.75em !important;
      line-height: 0 !important;
    }

    body :where(sup, sub) :where(*):not(:where(svg *, math *)) {
      font-size: inherit !important;
    }

    /* TOC chapters can share a source file; file boundaries are not chapter
       boundaries. Attribute-only markers preserve the original CFI paths. */
    body [data-ra-chapter-start] {
      break-after: avoid !important;
    }

    body a[data-ra-chapter-start] {
      display: block !important;
      margin-block-end: 0 !important;
    }

    body [data-ra-chapter-start="next"] {
      ${
        settings.readingMode === "scroll"
          ? "margin-block-start: 64px !important; padding-block-start: 32px !important;"
          : "break-before: column !important;"
      }
    }

    ::selection {
      background: ${theme.selection} !important;
      color: ${theme.text} !important;
      -webkit-text-fill-color: ${theme.text};
    }

    ::-moz-selection {
      background: ${theme.selection} !important;
      color: ${theme.text} !important;
    }

    p,
    ul,
    ol,
    blockquote {
      ${flowMargins("0", paragraphSpacing)}
    }

    h1 {
      ${flowMargins("0", scaled(1.4))}
      font-size: ${scaled(2.1)} !important;
      line-height: 1.3 !important;
    }

    /* A heading stands nearer to its text than that text's paragraphs do to
       each other, and three times as far from the section it follows: distance
       alone says what it belongs to. */
    h2 {
      ${flowMargins(scaled(2.6), scaled(0.75))}
      font-size: ${scaled(1.65)} !important;
      line-height: 1.35 !important;
    }

    h3 {
      ${flowMargins(scaled(2.1), scaled(0.6))}
      font-size: ${scaled(1.3)} !important;
      line-height: 1.4 !important;
    }

    /* The larger the letters, the wider the white between them looks, across
       and down: headings in an alphabet are set closer both ways. Characters
       that fill their square have no such white to take out. The tracking has
       no specificity and no !important, so a publisher's own stands. */
    html[data-ra-alphabetic] h1 {
      line-height: 1.1 !important;
    }

    html[data-ra-alphabetic] h2 {
      line-height: 1.15 !important;
    }

    html[data-ra-alphabetic] :where(h3, h4, h5, h6) {
      line-height: 1.25 !important;
    }

    :where(html[data-ra-alphabetic] h1) {
      letter-spacing: -0.022em;
    }

    :where(html[data-ra-alphabetic] h2) {
      letter-spacing: -0.018em;
    }

    :where(html[data-ra-alphabetic] h3) {
      letter-spacing: -0.012em;
    }

    /* Media sitting on a text line — publisher glyph substitutes ("补字图"),
       inline icons — is marked data-ra-inline-media by the document pass and
       keeps the publisher's display and em sizing; only standalone artwork
       gets the block illustration treatment. :where() keeps zero specificity
       so later rules below (and test/publisher overrides) win as before. */
    :where(img, svg, video, canvas):where(:not([data-ra-inline-media])) {
      display: block !important;
      width: auto !important;
      max-width: min(100%, 512px) !important;
      height: auto !important;
      ${flowMargins(scaled(1.65), scaled(1.65), "auto")}
    }

    /* Image-only pages use publisher wrappers for positioning, not tabular
       data. Keep those nodes for CFI navigation, but give the artwork the
       available page area without prose spacing or table-cell borders. */
    html[data-foliate-image-page] body {
      line-height: 0 !important;
    }

    html[data-foliate-image-page] body :where(div, p, figure, table, thead, tbody, tfoot, tr, th, td, section, article, a, span):not(:where(svg *)) {
      display: block !important;
      width: auto !important;
      height: auto !important;
      min-width: 0 !important;
      min-height: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      line-height: 0 !important;
      break-before: auto !important;
      break-after: auto !important;
    }

    /* A non-breaking-space spacer still has glyph height in WebKit even with
       line-height: 0. Empty wrappers must not push full-page artwork down. */
    html[data-foliate-image-page] body :where(div, p, figure, table, thead, tbody, tfoot, tr, th, td, section, article, a, span):not(:where(svg *, :has(img, svg, video, canvas))),
    html[data-foliate-image-page] body > br {
      display: none !important;
    }

    html[data-foliate-image-page] body :where(img, svg, video, canvas) {
      ${flowMargins("0", "0", "auto")}
    }

    /* 掌阅式内联脚注（<img zy-footnote="注文" class="epub-footnote">）：这是
       正文里的角标记号，不是插图 —— 保持行内、缩到文字大小。注文本身在
       点击弹层里（见 FoliateReaderView 的 zy-footnote 点击接线）。 */
    ${INLINE_FOOTNOTE_SELECTOR} {
      display: inline-block !important;
      width: auto !important;
      height: 0.85em !important;
      margin: 0 0.15em !important;
      vertical-align: -0.05em !important;
      cursor: pointer !important;
    }

    /* EPUB 3 内联注释体（<aside epub:type="footnote">…</aside> 直接躺在正文
       段落之间）：规范要求阅读器把它们藏起来，只在 noteref 被点击时弹出 ——
       foliate 的 FootnoteHandler 正是这么做的（它对这种目标还专门回报
       hidden: true）。出版方 CSS 通常不自己隐藏（多看导出的 EPUB 甚至显式写
       display: block），所以隐藏得由我们来做，否则整章注文混在正文里。

       弹层不受影响：它在另一个 foliate-view 里重新加载片段，而且抽取的是
       aside 的子节点，我们注入的样式也不进那个 view。

       只匹配 aside —— <section epub:type="footnote"> 是成章的尾注页，该照常
       显示。两种属性写法都列上：XHTML 解析走命名空间，HTML 解析下属性名就是
       字面量 "epub:type"。 */
    aside[epub|type~="footnote"],
    aside[epub|type~="endnote"],
    aside[epub|type~="rearnote"],
    aside[epub|type~="note"],
    aside[epub\\:type~="footnote"],
    aside[epub\\:type~="endnote"],
    aside[epub\\:type~="rearnote"],
    aside[epub\\:type~="note"],
    aside[role~="doc-footnote"],
    aside[role~="doc-endnote"] {
      display: none !important;
    }

    figure {
      ${flowMargins(scaled(1.9), scaled(1.9), "auto")}
      max-width: min(100%, 512px) !important;
    }

    /* The figure keeps the distance; inside it the caption stays by its picture. */
    figure :where(img, svg, video, canvas):where(:not([data-ra-inline-media])) {
      ${flowMargins("0", "0", "auto")}
    }

    h4 {
      ${flowMargins(scaled(1.75), scaled(0.5))}
      font-size: ${scaled(1.1)} !important;
      line-height: 1.45 !important;
    }

    h5,
    h6 {
      ${flowMargins(scaled(1.4), scaled(0.4))}
      font-size: ${fontSize} !important;
      line-height: 1.5 !important;
    }

    /* A heading right under another belongs to it, not to a section before. */
    :is(h1, h2, h3, h4, h5) + :is(h2, h3, h4, h5, h6) {
      margin-block-start: ${scaled(0.75)} !important;
    }

    /* Links read as body text with a quiet underline, not a bright accent. */
    a {
      color: inherit !important;
      text-decoration: underline !important;
      text-decoration-color: ${theme.muted} !important;
      text-decoration-thickness: 0.06em !important;
      text-underline-offset: 0.18em !important;
    }

    a:hover {
      text-decoration-color: ${theme.text} !important;
    }

    ul,
    ol {
      padding-inline-start: 1.6em !important;
    }

    ul {
      list-style: disc !important;
    }

    ol {
      list-style: decimal !important;
    }

    li {
      ${flowMargins("0", "0.4em")}
      padding-inline-start: 0.25em !important;
    }

    li::marker {
      color: ${theme.muted} !important;
    }

    ul ul,
    ul ol,
    ol ul,
    ol ol {
      ${flowMargins("0.4em", "0")}
    }

    /* Must stay below the body-wide font-family override: equal specificity,
       so these win by source order. pre is listed for its bare text nodes —
       the UA's monospace default loses to the author-important override. */
    pre,
    code,
    kbd,
    samp {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace !important;
      font-size-adjust: none;
      text-autospace: no-autospace;
      hyphens: none;
    }

    code,
    kbd,
    samp {
      font-size: 0.875em !important;
    }

    :not(pre) > code {
      padding: 0.1em 0.35em !important;
      background: ${theme.faint} !important;
      /* The design system's mark radius (radius.css), as chat inline code uses. */
      border-radius: 4px !important;
    }

    pre {
      ${flowMargins("0", paragraphSpacing)}
      padding: 16px 18.4px !important;
      background: ${theme.faint} !important;
      /* The design system's surface radius (radius.css), as chat code blocks use. */
      border-radius: 8px !important;
      line-height: 1.5 !important;
      /* Long lines wrap. In a scroller they would not have to, but a scroller is
         in one piece: of a listing longer than the page the rest was on no page. */
      white-space: pre-wrap !important;
      overflow-wrap: anywhere !important;
    }

    pre code {
      padding: 0 !important;
      background: none !important;
      font-size: inherit !important;
    }

    hr {
      ${flowMargins("40px", "40px", "auto")}
      border: none !important;
      border-block-start: 1px solid ${theme.rule} !important;
    }

    table {
      width: 100% !important;
      ${flowMargins("0", paragraphSpacing)}
      border-collapse: collapse !important;
      font-size: 0.95em !important;
    }

    th,
    td {
      padding: 0.5em 0.7em !important;
      border: 1px solid ${theme.rule} !important;
      text-align: start !important;
      vertical-align: top !important;
      font-variant-numeric: tabular-nums;
    }

    th {
      font-weight: ${Math.max(600, fontWeight)} !important;
    }

    figcaption {
      margin-block-start: ${scaled(0.6)} !important;
      color: ${theme.muted} !important;
      font-size: 0.85em !important;
      text-align: center !important;
    }

    blockquote {
      padding-inline-start: 20px !important;
      border-inline-start: 2px solid ${theme.rule} !important;
    }
${pageContentCss(settings, inBookPx(bodyPadding.inline), fontSize)}${assets.reducedMotion ? REDUCED_MOTION_CONTENT_CSS : ""}  `;
}

/**
 * Inline style for the in-settings reading preview, mirroring the engine CSS
 * above so the preview reflects the live settings without re-deriving values.
 */
export function getReaderPreviewStyle(
  settings: ReaderSettings,
  assets: Pick<ReaderContentAssets, "palette" | "pluginFont" | "fontSizeAdjust">,
): CSSProperties & {
  "--ra-reader-preview-paragraph-spacing": string;
  "--ra-reader-preview-text-indent": string;
} {
  const theme = assets.palette;
  const typography = resolveReaderTypography(settings);
  return {
    "--ra-reader-preview-paragraph-spacing": typography.paragraphSpacing,
    // "0" when the publisher's own indent is followed — the preview text is
    // ours, so following it means no indent here either way.
    "--ra-reader-preview-text-indent": typography.textIndent ?? "0",
    backgroundColor: theme.bg,
    color: theme.text,
    fontFamily: resolveReaderFontStack(settings.fontFamily, assets.pluginFont),
    fontSize: typography.fontSize,
    ...(assets.fontSizeAdjust && interfaceIsAlphabetic() ? { fontSizeAdjust: assets.fontSizeAdjust } : {}),
    fontWeight: READER_FONT_WEIGHTS[resolveReaderFontWeight(settings.fontWeight, settings.fontFamily)],
    // The preview's text is in the interface's language.
    lineHeight:
      settings.typographyMode === "custom"
        ? typography.lineHeight
        : readerLineHeight(settings.lineSpacing, interfaceLanguage()),
    // The preview text is ours, so `book` — "whatever the publisher chose" —
    // has no publisher to defer to; it shows the unforced default.
    textAlign: settings.textAlign === "justify" ? "justify" : "start",
  };
}
