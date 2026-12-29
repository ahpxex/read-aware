import { useMemo } from "react";
import { useAtomValue } from "jotai";
import { pluginThemesAtom } from "@/features/plugins/state/plugin-store";
import { useTranslation } from "@/i18n";
import {
  applyReaderThemeSelection,
  readerThemeSwatch,
  resolveReaderPalette,
  type ReaderPalette,
} from "../lib/reader-theme";
import { pageColorOptions } from "../lib/reader-setting-options";
import type { ReaderSettingsPreferences, ReaderTheme, ReaderThemePreference } from "../lib/reader-settings";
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

/** Every page color there is to choose, the plugins' after the built-in ones, as a swatch, and how one is chosen. */
export function usePageColors() {
  const { t } = useTranslation("reader");
  const pluginThemes = useAtomValue(pluginThemesAtom);
  const pluginOptions = usePluginReaderThemeOptions();
  return {
    options: [...pageColorOptions(t), ...pluginOptions].map((option) => ({
      ...option,
      ...readerThemeSwatch(option.value, pluginThemes),
    })),
    apply: (prefs: ReaderSettingsPreferences, theme: ReaderThemePreference) =>
      applyReaderThemeSelection(prefs, theme, pluginThemes),
  };
}
