import { expect, test } from "bun:test";
import { contrast, dominantColor, spineColor, type Rgb } from "./cover-color";
import { spineTitle } from "./spine-title";

const picture = (...areas: [Rgb, number][]) =>
  areas.flatMap(([[r, g, b], count]) => Array(count).fill([r, g, b, 255]).flat());

test("a spine has the color most of the cover has", () => {
  expect(dominantColor(picture([[250, 250, 250], 80], [[180, 30, 30], 20]))).toEqual([250, 250, 250]);
  // Between equals, the one that is a color.
  expect(dominantColor(picture([[90, 90, 90], 50], [[180, 30, 30], 50]))).toEqual([180, 30, 30]);
  // Near shades, as a photograph has them, are one color.
  expect(dominantColor(picture([[60, 90, 66], 30], [[62, 92, 70], 30], [[240, 240, 240], 40]))).toEqual([61, 91, 68]);
});

test("what cannot be seen has no color", () => {
  expect(dominantColor([])).toBeNull();
  expect(dominantColor([200, 10, 10, 0])).toBeNull();
});

test("a title reads on every spine", () => {
  for (let r = 0; r <= 255; r += 51)
    for (let g = 0; g <= 255; g += 51)
      for (let b = 0; b <= 255; b += 51) {
        const ink = spineColor([r, g, b]).ink.match(/\d+/g)!.map(Number) as unknown as Rgb;
        expect(contrast([r, g, b], ink)).toBeGreaterThan(4);
      }
});

test("a spine leaves the subtitle to the cover", () => {
  expect(spineTitle("Frankenstein; or, The Modern Prometheus")).toBe("Frankenstein");
  expect(spineTitle("三体（典藏版）")).toBe("三体");
  expect(spineTitle("Catch-22")).toBe("Catch-22");
  expect(spineTitle("(Untitled)")).toBe("(Untitled)");
});
