import { describe, expect, test } from "bun:test";
import { barKeyAt } from "./active-bar";

const margin = { left: 2, right: 2 };
const days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
// A 7-bar chart at x = 100: a 140px plot from 102 to 242, 20px per column.
const surface = { left: 100, width: 144 };

describe("barKeyAt", () => {
  test("each column of the plot belongs to its bar", () => {
    days.forEach((day, index) => {
      expect(barKeyAt(days, surface, 102 + index * 20, margin)).toBe(day);
      expect(barKeyAt(days, surface, 102 + index * 20 + 19.9, margin)).toBe(day);
    });
  });

  test("the margins belong to the nearest column", () => {
    expect(barKeyAt(days, surface, 100, margin)).toBe("mon");
    expect(barKeyAt(days, surface, 90, margin)).toBe("mon");
    expect(barKeyAt(days, surface, 243.5, margin)).toBe("sun");
    expect(barKeyAt(days, surface, 400, margin)).toBe("sun");
  });

  test("a single bar takes the whole plot", () => {
    expect(barKeyAt(["only"], surface, 170, margin)).toBe("only");
  });

  test("there is no column without bars or without a plot", () => {
    expect(barKeyAt([], surface, 170, margin)).toBeNull();
    expect(barKeyAt(days, { left: 100, width: 4 }, 102, margin)).toBeNull();
  });
});
