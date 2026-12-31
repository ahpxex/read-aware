import { describe, expect, test } from "bun:test";
import { glancePlacement } from "./glance-placement";

const PAGE = { left: 0, top: 0, right: 1000, bottom: 800 };
const words = (top: number, height = 20) => ({ left: 450, top, width: 100, height });

describe("where the card about selected words stands", () => {
  test("under the words, whose bar is over them", () => {
    const { edge, left, width, maxHeight } = glancePlacement(words(200), { top: 150, height: 38 }, PAGE, 800);
    expect(edge).toEqual({ top: 228 });
    expect(left + width / 2).toBe(500);
    expect(maxHeight).toBeGreaterThan(300);
  });

  test("under the bar where that had to go under the words", () => {
    expect(glancePlacement(words(5), { top: 37, height: 38 }, PAGE, 800).edge).toEqual({ top: 83 });
  });

  test("over the bar near the bottom of the page, growing away from it", () => {
    expect(glancePlacement(words(740), { top: 690, height: 38 }, PAGE, 800).edge).toEqual({ bottom: 118 });
  });

  test("on the far side from the bar where the words fill the page, and never under it", () => {
    const low = glancePlacement(words(10, 780), { top: 750, height: 38 }, PAGE, 800);
    expect(low.edge).toEqual({ top: 12 });
    expect(low.maxHeight).toBeGreaterThanOrEqual(120);
    const high = glancePlacement(words(10, 780), { top: 12, height: 38 }, PAGE, 800);
    expect(high.edge).toEqual({ bottom: 12 });
    expect(800 - 12 - high.maxHeight).toBeGreaterThan(50);
  });
});
