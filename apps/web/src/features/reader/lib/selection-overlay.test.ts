import { expect, test } from "bun:test";
import { passageAnchor } from "./selection-overlay";

const line = (left: number, top: number, width: number) => ({ left, top, width, height: 20 });

test("a menu keeps clear of every line of its passage", () => {
  expect(passageAnchor([])).toBeNull();
  expect(passageAnchor([line(30, 100, 60)])).toEqual(line(30, 100, 60));
  // Two pieces of one line, then two lines more.
  expect(passageAnchor([line(80, 100, 60), line(140, 101, 160), line(20, 124, 280), line(20, 148, 50)])).toEqual({
    left: 20,
    top: 100,
    width: 280,
    height: 68,
  });
});

test("a passage that runs into the next column is held where it ends", () => {
  expect(passageAnchor([line(20, 700, 280), line(340, 40, 280), line(340, 64, 90)])).toEqual({
    left: 340,
    top: 40,
    width: 280,
    height: 44,
  });
});
