import { expect, test } from "bun:test";
import { besidePlacement } from "./beside-placement";

const view = { left: 0, top: 0, right: 1000, bottom: 800 };
const at = (left: number, top: number) => ({ left, top, width: 40, height: 20 });

test("the card goes under its words, and grows down", () => {
  expect(besidePlacement(at(480, 100), view, 800)).toEqual({
    left: 308,
    width: 384,
    maxHeight: 352,
    edge: { top: 128 },
  });
});
test("near the bottom it stands over them, and grows up", () => {
  expect(besidePlacement(at(480, 700), view, 800).edge).toEqual({ bottom: 108 });
});
test("it stays inside a phone's safe area, no taller than the room beside the words", () => {
  const phone = { left: 0, top: 59, right: 390, bottom: 810 };
  const placed = besidePlacement(at(2, 420), phone, 844);
  expect(placed).toMatchObject({ left: 12, width: 366, edge: { top: 448 } });
  expect(placed.maxHeight).toBe(350);
});
