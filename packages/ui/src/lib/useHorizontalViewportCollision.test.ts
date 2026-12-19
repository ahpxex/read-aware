import { expect, test } from "bun:test";
import { viewportShift } from "./useHorizontalViewportCollision";

const viewport = { left: 0, right: 1024 };

test("a panel right-aligned to a trigger near the left edge moves right to start 8px from it", () => {
  // A 320px panel right-aligned to a header trigger whose right edge is 40px in (0d9eef1b).
  const rect = { left: 40 - 320, right: 40, width: 320 };
  const shift = viewportShift(rect, 0, viewport);
  expect(rect.left + shift).toBe(8);
});

test("a panel running off the right edge moves left to end 8px inside it", () => {
  const rect = { left: 900, right: 1220, width: 320 };
  expect(rect.right + viewportShift(rect, 0, viewport)).toBe(1024 - 8);
});

test("a panel already inside stays where it is", () => {
  expect(viewportShift({ left: 100, right: 420, width: 320 }, 0, viewport)).toBe(0);
});

test("a panel wider than the viewport pins to the left gap", () => {
  const rect = { left: 200, right: 1300, width: 1100 };
  expect(rect.left + viewportShift(rect, 0, viewport)).toBe(8);
});

test("the shift is measured from the natural position, so measuring a shifted panel again keeps it", () => {
  const natural = { left: -280, right: 40, width: 320 };
  const shift = viewportShift(natural, 0, viewport);
  const drawn = { left: natural.left + shift, right: natural.right + shift, width: 320 };
  expect(viewportShift(drawn, shift, viewport)).toBe(shift);
});

test("the visible viewport's offset counts, as when the page is pinch-zoomed", () => {
  const rect = { left: 90, right: 410, width: 320 };
  expect(rect.left + viewportShift(rect, 0, { left: 100, right: 500 })).toBe(108);
});
