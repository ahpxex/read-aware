import type { TFunction } from "i18next";
import type {
  FixedLayoutColor,
  ReaderFontFamily,
  ReaderFontSize,
  ReaderFontWeight,
  ReaderLineSpacing,
  ReaderPageMargins,
  ReaderParagraphSpacing,
  ReaderTextAlign,
  ReaderTextIndent,
  ReaderThemePreference,
  ReadingMode,
} from "./reader-settings";

import { readerFontWeightPresets } from "./reader-settings";

/**
 * Shared option lists for the reader appearance controls. Consumed by both the
 * global Reading settings panel and the in-reader appearance popover so the two
 * surfaces stay in lockstep. (The font picker is its own component — see
 * `FontField` — because its options are dynamic.)
 *
 * Each builder takes a `t` bound to the `reader` namespace and returns the
 * options with localized labels, so the two surfaces share one set of strings.
 */

export function fontSizeOptions(t: TFunction<"reader">): { value: ReaderFontSize; label: string }[] {
  return (["xx-small", "x-small", "small", "medium", "large", "x-large", "xx-large", "xxx-large"] as const).map(
    (value) => ({ value, label: t(`fontSizeOption.${value}`) }),
  );
}

export function fontWeightOptions(
  t: TFunction<"reader">,
  fontFamily?: ReaderFontFamily,
): { value: ReaderFontWeight; label: string }[] {
  return readerFontWeightPresets(fontFamily).map((value) => ({
    value,
    label: t(`fontWeightOption.${value}`),
  }));
}

export function lineSpacingOptions(t: TFunction<"reader">): { value: ReaderLineSpacing; label: string }[] {
  return (["compact", "comfortable", "relaxed"] as const).map((value) => ({
    value,
    label: t(`lineSpacingOption.${value}`),
  }));
}

export function paragraphSpacingOptions(t: TFunction<"reader">): { value: ReaderParagraphSpacing; label: string }[] {
  return (["tight", "normal", "loose"] as const).map((value) => ({
    value,
    label: t(`paragraphSpacingOption.${value}`),
  }));
}

/** The page margins as the width they leave the text, from the narrowest: the widest margins come first. */
export function textWidthOptions(t: TFunction<"reader">): { value: ReaderPageMargins; label: string }[] {
  return [
    { value: "wide", label: t("textWidthOption.narrow") },
    { value: "medium", label: t("textWidthOption.medium") },
    { value: "slim", label: t("textWidthOption.wide") },
    { value: "narrow", label: t("textWidthOption.full") },
  ];
}

export function textIndentOptions(t: TFunction<"reader">): { value: ReaderTextIndent; label: string }[] {
  return (["book", "none", "two"] as const).map((value) => ({
    value,
    label: t(`textIndentOption.${value}`),
  }));
}

export function textAlignOptions(t: TFunction<"reader">): { value: ReaderTextAlign; label: string }[] {
  return (["book", "start", "justify"] as const).map((value) => ({
    value,
    label: t(`textAlignOption.${value}`),
  }));
}

export function readingModeOptions(t: TFunction<"reader">): { value: ReadingMode; label: string }[] {
  return (["scroll", "paginated-single", "paginated-double"] as const).map((value) => ({
    value,
    label: t(`readingModeOption.${value}`),
  }));
}

export function fixedLayoutColorOptions(t: TFunction<"reader">): { value: FixedLayoutColor; label: string }[] {
  return (["theme", "original"] as const).map((value) => ({
    value,
    label: t(`fixedLayoutColorOption.${value}`),
  }));
}

export function pageColorOptions(t: TFunction<"reader">): { value: ReaderThemePreference; label: string }[] {
  return (["auto", "light", "warm", "sepia", "dark"] as const).map((value) => ({
    value,
    label: t(`pageColorOption.${value}`),
  }));
}
