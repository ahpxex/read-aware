/**
 * Reader page-color resolution — the single seam between a stored
 * `ReaderTheme` value and the six-color palette everything renders with.
 *
 * Built-ins live in the table below; a `plugin:<pluginId>:<themeId>` value
 * resolves through the plugin theme registry, falling back to `light` while
 * its plugin is missing (disabled, still starting, or uninstalled). Every
 * consumer of a palette — the injected book CSS, the workspace background,
 * the completion screen, the settings preview — goes through
 * `resolveReaderPalette`, so plugin themes reach all of them at once.
 */
import { findRegisteredByRef, isPluginRef } from "@/features/plugins/lib/plugin-theme";
import type { RegisteredPluginTheme } from "@/features/plugins/lib/plugin-types";
import type {
  BuiltinReaderTheme,
  ReaderFontFamily,
  ReaderSettingsPreferences,
  ReaderTheme,
  ReaderThemePreference,
} from "./reader-settings";

/** The palette a reader theme paints book pages with. */
export type ReaderPalette = {
  background?: { url: string; opacity: number; dim: number };
  bg: string;
  text: string;
  selection: string;
  rule: string;
  faint: string;
  muted: string;
};

/**
 * `muted` is the faintest text on a page (running header and footer, the
 * completion screen's secondary lines): each is the least opacity that still
 * reads at 4.5:1 against its own `bg`, also with `faint` over it (WCAG AA),
 * which the story tests' axe checks hold it to.
 *
 * The light pages step from white to tan, each far enough from the next to be
 * told apart as a swatch (CIEDE2000 above 4). `light` stops just short of pure
 * white, which glares behind a page of text; it is a neutral, so a picture on a
 * white ground does not stand out from it. `warm`, named Cream, keeps the id it
 * has in readers' settings and plugins. `sepia` is the deeper tan, with a brown
 * ink of its own.
 */
export const BUILTIN_READER_PALETTES: Record<BuiltinReaderTheme, ReaderPalette> = {
  light: {
    bg: "#fafaf9",
    text: "#1c1917",
    selection: "rgba(168, 162, 158, 0.34)",
    rule: "rgba(28, 25, 23, 0.14)",
    faint: "rgba(28, 25, 23, 0.05)",
    muted: "rgba(28, 25, 23, 0.62)",
  },
  warm: {
    bg: "#f7f1e4",
    text: "#292524",
    selection: "rgba(168, 162, 158, 0.34)",
    rule: "rgba(41, 37, 36, 0.16)",
    faint: "rgba(41, 37, 36, 0.05)",
    muted: "rgba(41, 37, 36, 0.66)",
  },
  sepia: {
    bg: "#f1e2c9",
    text: "#2e251d",
    selection: "rgba(168, 162, 158, 0.34)",
    rule: "rgba(46, 37, 29, 0.18)",
    faint: "rgba(46, 37, 29, 0.05)",
    muted: "rgba(46, 37, 29, 0.7)",
  },
  dark: {
    bg: "#1c1917",
    text: "#d6d3d1",
    selection: "rgba(168, 162, 158, 0.28)",
    rule: "rgba(214, 211, 209, 0.2)",
    faint: "rgba(214, 211, 209, 0.07)",
    muted: "rgba(214, 211, 209, 0.6)",
  },
};

/**
 * What every page paints with in e-ink mode, whatever page color is chosen:
 * paper white and true black. A tinted page or a gray wash dithers on an
 * e-paper panel and costs contrast, and a dark page refreshes worst of all.
 * Rules and code backgrounds stay just strong enough to survive the panel's
 * coarse gray levels.
 */
export const EINK_READER_PALETTE: ReaderPalette = {
  bg: "#ffffff",
  text: "#000000",
  selection: "rgba(0, 0, 0, 0.2)",
  rule: "#808080",
  faint: "#eeeeee",
  muted: "#333333",
};

/**
 * The app's semantic color tokens, restated in a palette's colors: set on a
 * surface painted with the reader's palette instead of the app canvas (the
 * completion screen), so shared components inside it (an `InlineError`, a
 * `Caption`) read against the page they sit on, not the app's theme.
 */
export function readerPaletteTokens(palette: ReaderPalette): Record<`--${string}`, string> {
  return {
    "--color-fg": palette.text,
    "--color-fg-muted": palette.muted,
    "--color-fg-subtle": palette.muted,
    "--color-border": palette.rule,
    "--color-fill": palette.faint,
    "--ra-main-surface-color": palette.bg,
  };
}

/** The registered plugin theme behind a reader theme value, if any. */
export function findPluginReaderTheme(
  theme: ReaderTheme | ReaderThemePreference,
  pluginThemes: readonly RegisteredPluginTheme[],
): RegisteredPluginTheme | null {
  if (!isPluginRef(theme)) return null;
  const entry = findRegisteredByRef(theme, pluginThemes);
  return entry?.reader ? entry : null;
}

/**
 * Resolve a concrete reader theme to its palette (the light one for danglers).
 * E-ink mode overrides every theme with `EINK_READER_PALETTE`; a swatch, which
 * shows what a choice looks like, resolves without it.
 */
export function resolveReaderPalette(
  theme: ReaderTheme,
  pluginThemes: readonly RegisteredPluginTheme[],
  display: { eink: boolean } = { eink: false },
): ReaderPalette {
  if (display.eink) return EINK_READER_PALETTE;
  if (isPluginRef(theme)) {
    const entry = findPluginReaderTheme(theme, pluginThemes);
    return entry?.reader
      ? { ...entry.reader.palette, background: entry.readerBackground }
      : BUILTIN_READER_PALETTES.light;
  }
  return BUILTIN_READER_PALETTES[theme];
}

/**
 * Selecting a page color in either appearance surface goes through here.
 * Built-ins just switch the theme; a plugin theme additionally applies its
 * declared typography as a one-shot preset — seeding the ordinary settings,
 * which stay freely editable afterwards (re-selecting re-applies).
 */
export function applyReaderThemeSelection(
  prefs: ReaderSettingsPreferences,
  theme: ReaderThemePreference,
  pluginThemes: readonly RegisteredPluginTheme[],
): ReaderSettingsPreferences {
  const next: ReaderSettingsPreferences = { ...prefs, theme };
  const typography = findPluginReaderTheme(theme, pluginThemes)?.reader?.typography;
  if (!typography) return next;
  if (typography.fontFamily) next.fontFamily = typography.fontFamily as ReaderFontFamily;
  if (typography.fontSize) next.fontSize = typography.fontSize;
  if (typography.fontWeight) next.fontWeight = typography.fontWeight;
  if (typography.lineSpacing) next.lineSpacing = typography.lineSpacing;
  if (typography.paragraphSpacing) next.paragraphSpacing = typography.paragraphSpacing;
  return next;
}

/**
 * How a page-color choice looks, for a swatch: its background and text colors,
 * plus the dark pair for `auto`, which switches between light and dark with
 * the app.
 */
export function readerThemeSwatch(
  theme: ReaderThemePreference,
  pluginThemes: readonly RegisteredPluginTheme[],
): { colors: { background: string; foreground: string }; alternate?: { background: string; foreground: string } } {
  const pair = (palette: ReaderPalette) => ({ background: palette.bg, foreground: palette.text });
  if (theme === "auto") {
    return { colors: pair(BUILTIN_READER_PALETTES.light), alternate: pair(BUILTIN_READER_PALETTES.dark) };
  }
  return { colors: pair(resolveReaderPalette(theme, pluginThemes)) };
}
