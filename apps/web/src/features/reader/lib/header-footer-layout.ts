import {
  HEADER_FOOTER_POSITIONS,
  isHeaderFooterPluginItem,
  type HeaderFooterItem,
  type HeaderFooterSettings,
} from "@/domain/settings/header-footer-settings";

/** Pixel height of each strip. The paginator borrows it from the page margin
 *  (see `--foliate-reserved-*` on the reader viewport), so an active strip
 *  never reflows text that already fits. */
export const READER_STRIP_HEIGHT_PX = 24;

export type HeaderFooterBand = Record<"left" | "center" | "right", HeaderFooterItem[]>;

export type HeaderFooterLayout = {
  /** Null when the strip is disabled or no item lands on it. */
  header: HeaderFooterBand | null;
  footer: HeaderFooterBand | null;
};

/**
 * Read the configured slots into the six strip positions, keeping each slot's
 * stored order. `battery` silently drops where the platform can't report it,
 * and a band with no items reserves no space at all. A book that reads without
 * strips (scrolled, unless the reader asked for them there) has neither band.
 *
 * `pluginItems` are the ones plugins have now; one that is placed and not
 * among them drops out too. Null while the plugins are still starting: a
 * placed item then holds its room, so the page does not lay out twice.
 */
export function resolveHeaderFooterLayout(
  settings: HeaderFooterSettings,
  {
    batteryAvailable,
    pluginItems = null,
    without = false,
  }: { batteryAvailable: boolean; pluginItems?: ReadonlySet<string> | null; without?: boolean },
): HeaderFooterLayout {
  const bands: Record<"header" | "footer", HeaderFooterBand> = {
    header: { left: [], center: [], right: [] },
    footer: { left: [], center: [], right: [] },
  };
  const offered = (item: HeaderFooterItem) =>
    isHeaderFooterPluginItem(item) ? !pluginItems || pluginItems.has(item) : item !== "battery" || batteryAvailable;
  if (settings.enabled && !without) {
    for (const position of HEADER_FOOTER_POSITIONS) {
      const [band, column] = position.split("-") as ["header" | "footer", "left" | "center" | "right"];
      bands[band][column] = settings.slots[position].filter(offered);
    }
  }
  const occupied = (band: HeaderFooterBand) => band.left.length > 0 || band.center.length > 0 || band.right.length > 0;
  return {
    header: occupied(bands.header) ? bands.header : null,
    footer: occupied(bands.footer) ? bands.footer : null,
  };
}
