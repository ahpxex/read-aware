/**
 * The settings feature's public surface for other features (see the
 * `features-via-public-index` dependency rule). Only what another feature
 * legitimately shares is exported here.
 */

// The display mode: imperative motion (programmatic scrolling, deferred
// transitions, gesture settles, the reader's paging) honors the Motion
// setting, e-ink mode and the OS preference alike; e-ink mode itself decides
// the reader's swipe behavior and which page-color controls are offered.
export { isEinkActive, preferredScrollBehavior, prefersReducedMotion } from "./lib/app-settings";
export { useDisplayMode } from "./hooks/useDisplayMode";

// The reader's typography pipeline resolves a `user:` selection against the
// imported-font registry and emits its @font-face.
export { findUserFont, userFontFaceCss, userFontsAtom } from "./lib/user-fonts";

// What the page takes from the reader's settings: the mode a book reads in and
// the margins its header and footer line up with.
export { readingModeForBook } from "./lib/reader-settings";
export { readerTextMargins } from "./lib/reader-css";
export { readerFontSizeAdjust } from "./lib/reader-x-height";

export { BUILTIN_READER_PALETTES, readerPaletteTokens } from "./lib/reader-theme";
export type { ReaderPalette } from "./lib/reader-theme";
// The page after a book's last one is on the book's own paper.
export { useReaderPalette } from "./hooks/useReaderPalette";
export type { ReaderTheme } from "./lib/reader-settings";
export { ReaderBackgroundLayer } from "./components/ReaderBackgroundLayer";
// The reader's appearance panel is made of the Reading settings page's controls.
export { AppearanceTabs } from "./components/AppearanceTabs";
export { PageColorChoice } from "./components/PageColorChoice";
export { ScrollHeaderFooterRow } from "./components/ScrollHeaderFooterRow";
export { fixedLayoutColorOptions, readingModeOptions } from "./lib/reader-setting-options";
export type { ReaderSettingsPreferences } from "./lib/reader-settings";

// Surfaces that name a shortcut render its keys the way Settings → Shortcuts does.
export { chordToTokens, resolveBinding } from "./lib/shortcuts";

// Another feature's settings page (Reminders) uses the same page frame and groups.
export { SettingsPage } from "./components/SettingsPage";
export { SettingsGroup } from "./components/SettingsGroup";
