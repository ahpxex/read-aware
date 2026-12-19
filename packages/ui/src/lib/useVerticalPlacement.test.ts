import { expect, test } from "bun:test";
import { resolveVerticalPlacement } from "./useVerticalPlacement";

const viewport = { top: 0, bottom: 800 };
// Popover's and DropdownMenu's room: an 8px gap to the anchor plus 8px to the edge.
const margin = 16;

test("a surface that does not fit below its anchor flips up and takes the room above", () => {
  // A row 60px above the window's bottom, with 200px of menu (066cd691).
  const anchor = { top: 712, bottom: 740 };
  expect(resolveVerticalPlacement({ anchor, viewport, margin, desired: 200, side: "auto" })).toEqual({
    side: "top",
    space: 712 - 16,
  });
});

test("a surface that fits below stays below, even with more room above", () => {
  const anchor = { top: 500, bottom: 528 };
  expect(resolveVerticalPlacement({ anchor, viewport, margin, desired: 200, side: "auto" })).toEqual({
    side: "bottom",
    space: 800 - 528 - 16,
  });
});

test("it stays below when above offers no more room than below", () => {
  const anchor = { top: 380, bottom: 420 };
  expect(resolveVerticalPlacement({ anchor, viewport, margin, desired: 600, side: "auto" }).side).toBe("bottom");
});

test("an explicit side is kept and capped to the room on that side", () => {
  const anchor = { top: 712, bottom: 740 };
  expect(resolveVerticalPlacement({ anchor, viewport, margin, desired: 200, side: "bottom" })).toEqual({
    side: "bottom",
    space: 800 - 740 - 16,
  });
  expect(
    resolveVerticalPlacement({ anchor: { top: 40, bottom: 68 }, viewport, margin, desired: 10, side: "top" }),
  ).toEqual({ side: "top", space: 40 - 16 });
});

test("room is whole pixels within the visible viewport, never negative", () => {
  const offset = { top: 100, bottom: 500 };
  expect(
    resolveVerticalPlacement({
      anchor: { top: 120.7, bottom: 140 },
      viewport: offset,
      margin,
      desired: 0,
      side: "top",
    }),
  ).toEqual({ side: "top", space: 4 });
  expect(
    resolveVerticalPlacement({
      anchor: { top: 480, bottom: 496 },
      viewport: offset,
      margin,
      desired: 0,
      side: "bottom",
    }),
  ).toEqual({ side: "bottom", space: 0 });
});
