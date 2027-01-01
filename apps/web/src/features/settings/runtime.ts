/**
 * The settings feature's public surface without its interface: how the app
 * moves and what the page is painted with. The settings pages and the search
 * over them list plugins and menus, so what plugins and the AI feature need
 * stays apart from what the index exports: importing both from one module
 * would close an import cycle.
 */

// The display mode: imperative motion (programmatic scrolling, deferred
// transitions, gesture settles, the reader's paging) honors the Motion
// setting, e-ink mode and the OS preference alike; e-ink mode itself decides
// the reader's swipe behavior and which page-color controls are offered.
export { isEinkActive, preferredScrollBehavior, prefersReducedMotion } from "./lib/app-settings";
export { useDisplayMode } from "./hooks/useDisplayMode";

// A plugin's theme is laid over the reader's own palettes.
export { BUILTIN_READER_PALETTES, readerPaletteTokens, type ReaderPalette } from "./lib/reader-theme";
