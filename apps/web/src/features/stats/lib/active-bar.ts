/** The plot box's horizontal margins inside the chart surface (`CHART_MARGIN`). */
export type ChartSideMargins = { left: number; right: number };

/**
 * The bar column under a pointer at `clientX`, for a categorical bar chart
 * drawn across `surface` (the chart wrapper's client rect) with `margin`
 * around its plot. The plot width is split evenly between `keys`, in render
 * order, which matches recharts' categorical band layout. A pointer in the
 * margin belongs to the nearest column; with no keys or no plot width there
 * is no column (null).
 */
export function barKeyAt(
  keys: readonly string[],
  surface: { left: number; width: number },
  clientX: number,
  margin: ChartSideMargins,
): string | null {
  if (keys.length === 0) return null;
  const plotWidth = surface.width - margin.left - margin.right;
  if (plotWidth <= 0) return null;
  const x = clientX - surface.left - margin.left;
  const index = Math.min(keys.length - 1, Math.max(0, Math.floor((x / plotWidth) * keys.length)));
  return keys[index] ?? null;
}
