import { describe, expect, test } from "bun:test";
import { fitPrimaryNav } from "./primary-nav-fit";

// Library / Agent / Notes / Reading stats, roughly as a phone header sets them.
const widths = [50, 40, 40, 90];
const gap = 20;
const full = 50 + 40 + 40 + 90 + 3 * gap; // 280

describe("fitPrimaryNav", () => {
  test("shows every destination when they all fit", () => {
    expect(fitPrimaryNav(widths, gap, full, 0)).toEqual([0, 1, 2, 3]);
    expect(fitPrimaryNav(widths, gap, 400, 2)).toEqual([0, 1, 2, 3]);
  });

  test("folds from the tail one pixel short of the full width", () => {
    expect(fitPrimaryNav(widths, gap, full - 1, 0)).toEqual([0, 1, 2]);
  });

  test("keeps the longest prefix that fits", () => {
    // 50 + 20 + 40 = 110 fits; adding Notes needs 170.
    expect(fitPrimaryNav(widths, gap, 169, 0)).toEqual([0, 1]);
    expect(fitPrimaryNav(widths, gap, 170, 0)).toEqual([0, 1, 2]);
  });

  test("a folded current page takes the last slot that still fits", () => {
    // Reading stats is active: Library + Reading stats = 50 + 20 + 90 = 160.
    expect(fitPrimaryNav(widths, gap, 169, 3)).toEqual([0, 3]);
    // Library + Agent + Reading stats = 220.
    expect(fitPrimaryNav(widths, gap, 220, 3)).toEqual([0, 1, 3]);
    expect(fitPrimaryNav(widths, gap, 219, 3)).toEqual([0, 3]);
  });

  test("the current page alone when nothing else fits beside it", () => {
    expect(fitPrimaryNav(widths, gap, 100, 3)).toEqual([3]);
  });

  test("a page off the switcher folds like any other width", () => {
    expect(fitPrimaryNav(widths, gap, 169, -1)).toEqual([0, 1]);
  });

  test("always shows at least one destination", () => {
    expect(fitPrimaryNav(widths, gap, 10, 0)).toEqual([0]);
    expect(fitPrimaryNav(widths, gap, 10, -1)).toEqual([0]);
  });

  test("nothing to fit", () => {
    expect(fitPrimaryNav([], gap, 100, -1)).toEqual([]);
  });
});
