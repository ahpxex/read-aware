/**
 * The reading engine as the app finds it once loaded, for tests without a
 * webview: its parsing and content queries, from the engine's own sources.
 * Nothing that draws a page (the view, overlays, footnotes) is offered. The
 * DOM it parses with is the caller's to provide.
 *
 * The app loads the engine once and keeps it (`reader/lib/foliate-engine.ts`),
 * so in a test process the first engine a flow finds serves every later file.
 * Every test therefore installs this whole one, never just the parts it needs.
 */
import type { EngineAPI } from "@foliate/engine-api";

/** Installs the engine, and returns what puts back the one that was there. */
export async function installReadingEngine(): Promise<() => void> {
  // Imported here: a caller may have to install its DOM first.
  const [{ makeBook }, navigation, ranges] = await Promise.all([
    import("@foliate/book-loader"),
    import("@foliate/content-navigation"),
    import("@foliate/content-range"),
  ]);
  const engine: Partial<EngineAPI> = {
    makeBook,
    contentCFI: navigation.contentCFI,
    searchContentSection: navigation.searchContentSection,
    resolveTextQuote: navigation.resolveTextQuote,
    readContentRange: ranges.readContentRange,
    locateContentRange: ranges.locateContentRange,
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "__readawareFoliate");
  Object.defineProperty(globalThis, "__readawareFoliate", { configurable: true, writable: true, value: engine });
  return () => {
    if (previous) Object.defineProperty(globalThis, "__readawareFoliate", previous);
    else Reflect.deleteProperty(globalThis, "__readawareFoliate");
  };
}
