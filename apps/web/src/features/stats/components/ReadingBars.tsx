import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useActiveBar } from "../hooks/useActiveBar";
import type { StatsBar } from "../lib/reading-insights";
import { AXIS_TEXT_SIZE, BAR_CURSOR, barFill, CHART_MARGIN, DurationTooltip, INK, TOOLTIP_POSITION } from "./ChartKit";

type AxisTickProps = { className?: string; x: number | string; y: number | string; payload: { value: string } };

/**
 * A bar's label, with the year on a line below it where one begins: beside the
 * month it ran into the next. The class name is how the chart finds the size
 * of the type it measures the labels in.
 */
function AxisTick({ className, x, y, bar }: AxisTickProps & { bar?: StatsBar }) {
  return (
    <text className={className} x={x} y={y} fontSize={AXIS_TEXT_SIZE} fill={INK.subtle} textAnchor="middle">
      <tspan x={x} dy="0.71em">
        {bar?.label}
      </tspan>
      {bar?.year && (
        <tspan x={x} dy="1.2em">
          {bar.year}
        </tspan>
      )}
    </text>
  );
}

type ReadingBarsProps = {
  bars: StatsBar[];
  /** Chart height in px (default 160). */
  height?: number;
  className?: string;
};

/**
 * Reading-time bar chart over a bucket series, with the "current" bucket inked
 * darker. Built on recharts for clean axes, hover tooltips, and responsive
 * sizing; styled monochrome to match the design system. The bucket series itself
 * is derived in `reading-insights`.
 */
export function ReadingBars({ bars, height = 160, className }: ReadingBarsProps) {
  const dense = bars.length > 14;

  const data = bars.map((bar) => ({
    key: bar.key,
    ms: bar.ms,
    isCurrent: bar.isCurrent,
    caption: bar.key,
  }));
  const barByKey = new Map(bars.map((bar) => [bar.key, bar]));
  const { onChartClick, isEmphasized } = useActiveBar(data.map((d) => d.key));

  return (
    <div className={className} style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={CHART_MARGIN} barCategoryGap={dense ? "12%" : "22%"} onClick={onChartClick}>
          <XAxis
            dataKey="key"
            tickFormatter={(k: string) => barByKey.get(k)?.label ?? ""}
            // Every label, or every other one and so on where the chart is too narrow for all.
            interval={dense ? Math.floor(data.length / 8) : "equidistantPreserveStart"}
            tickLine={false}
            axisLine={{ stroke: INK.border }}
            tick={(tick: AxisTickProps) => <AxisTick {...tick} bar={barByKey.get(tick.payload.value)} />}
            minTickGap={2}
          />
          <YAxis hide domain={[0, "dataMax"]} />
          <Tooltip
            cursor={BAR_CURSOR}
            content={<DurationTooltip />}
            position={TOOLTIP_POSITION}
            isAnimationActive={false}
          />
          <Bar dataKey="ms" radius={[2, 2, 0, 0]} maxBarSize={30} isAnimationActive={false}>
            {data.map((d) => (
              <Cell key={d.key} fill={barFill(d.ms, isEmphasized(d.key, d.isCurrent))} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
