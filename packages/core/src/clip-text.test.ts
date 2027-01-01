import { expect, test } from "bun:test";
import { clipText } from "./clip-text";

test("text is cut to fit, and never through a character", () => {
  expect(clipText("harbour", 7)).toBe("harbour");
  for (let max = 1; max < 12; max++) {
    const clipped = clipText("a🌊b🌊c🌊d🌊", max);
    expect(clipped.length).toBeLessThanOrEqual(max);
    expect(clipped).not.toMatch(/\p{Surrogate}/u);
  }
});
