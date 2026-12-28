import { describe, expect, test } from "bun:test";
import { buildHeatmapGrid, computePeriodInsights } from "./reading-insights";

const at = (year: number, month: number, day: number) => new Date(year, month - 1, day, 12).getTime();

describe("the calendar's month names", () => {
  /** Two names closer than three weeks run into each other. */
  test("never stand closer together than a name is wide, on any day of the year", () => {
    for (let day = 0; day < 366; day += 1) {
      const { monthLabels } = buildHeatmapGrid({}, at(2026, 1, 1 + day));
      const gaps = monthLabels.slice(1).map((label, index) => label.col - monthLabels[index].col);
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(3);
    }
  });

  test("name a month the window opens near the end of only when its weeks leave room", () => {
    // The window of 28 December 2026 opens on 28 December 2025, a week before January's first.
    const december = buildHeatmapGrid({}, at(2026, 12, 28)).monthLabels;
    expect(december[0].col).toBeGreaterThan(0);
    // That of 10 December 2026 opens on 7 December 2025, with four weeks to go.
    const early = buildHeatmapGrid({}, at(2026, 12, 10)).monthLabels;
    expect(early[0].col).toBe(0);
  });
});

test("a year's bars name every month and carry the year apart from January's name", () => {
  const { bars } = computePeriodInsights({}, "year", at(2027, 3, 10), "en");
  const january = bars.find((bar) => bar.key === "2027-01");
  expect(january?.label).toBe("Jan");
  expect(january?.year).toBe("’27");
  expect(bars.filter((bar) => bar.year !== undefined)).toHaveLength(1);
  expect(bars.map((bar) => bar.label)).toContain("Dec");
});
