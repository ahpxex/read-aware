import { useCallback, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { CHART_MARGIN } from "../components/ChartKit";
import { barKeyAt } from "../lib/active-bar";

/**
 * Click-to-move emphasis for the stats bar charts. The inked bar defaults to
 * the chart's own notion of "current" (today, this month, the peak hour);
 * clicking / tapping anywhere in a bar's column moves the ink there and it
 * stays put.
 *
 * The column is resolved from the pointer position, not from recharts'
 * `activeLabel`: the tooltip state behind that field updates on a rAF-throttled
 * mousemove, and a touch tap fires its synthesized mousemove → click burst
 * within one frame — so at click time the state is still one tap behind.
 *
 * `keys` must be the bar keys in render order; the whole plot width is split
 * evenly between them (`barKeyAt`), which matches recharts' categorical band
 * layout as long as the chart uses `CHART_MARGIN`.
 */
export function useActiveBar(keys: readonly string[]) {
  const [activeKey, setActiveKey] = useState<string | null>(null);

  const onChartClick = useCallback(
    (_state: unknown, event: ReactMouseEvent<Element>) => {
      if (keys.length === 0) return;
      const key = barKeyAt(keys, event.currentTarget.getBoundingClientRect(), event.clientX, CHART_MARGIN);
      if (key !== null) setActiveKey(key);
    },
    [keys],
  );

  /** Whether `key` is the emphasized bar, given the chart's default choice. */
  const isEmphasized = useCallback(
    (key: string, isDefault: boolean) => (activeKey === null ? isDefault : activeKey === key),
    [activeKey],
  );

  return { onChartClick, isEmphasized };
}
