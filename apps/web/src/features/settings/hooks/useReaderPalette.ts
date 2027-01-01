import { useMemo } from "react";
import { useAtomValue } from "jotai";
import { pluginThemesAtom } from "@/features/plugins/runtime";
import { useTranslation } from "@/i18n";
import { readerThemeSwatch, resolveReaderPalette, type ReaderPalette } from "../lib/reader-theme";
import { pageColorOptions } from "../lib/reader-setting-options";
import type { ReaderTheme } from "../lib/reader-settings";
import { useDisplayMode } from "./useDisplayMode";
import { usePluginReaderThemeOptions } from "./usePluginReaderThemeOptions";

/**
 * The palette behind a concrete reader theme, tracking the plugin theme
 * registry live — a plugin theme applies the moment its plugin activates and
 * falls back to `light` when it goes away. E-ink mode paints every theme with
 * the e-ink palette.
 */
export function useReaderPalette(theme: ReaderTheme): ReaderPalette {
  const pluginThemes = useAtomValue(pluginThemesAtom);
  const { eink } = useDisplayMode();
  return useMemo(() => resolveReaderPalette(theme, pluginThemes, { eink }), [theme, pluginThemes, eink]);
}

/** Every page color there is to choose, the plugins' after the built-in ones, as a swatch. */
export function usePageColorOptions() {
  const { t } = useTranslation("reader");
  const pluginThemes = useAtomValue(pluginThemesAtom);
  const pluginOptions = usePluginReaderThemeOptions();
  return [...pageColorOptions(t), ...pluginOptions].map((option) => ({
    ...option,
    ...readerThemeSwatch(option.value, pluginThemes),
  }));
}
