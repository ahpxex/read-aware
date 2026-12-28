import { expect, test } from "bun:test";
import { readerFontSizeAdjust } from "./reader-x-height";

test("Latin faces are drawn as tall as Inter, a Chinese or unmeasured one at its own size", () => {
  expect(readerFontSizeAdjust("curated:inter")).toBe(0.546);
  expect(readerFontSizeAdjust("curated:lora")).toBe(0.546);
  expect(readerFontSizeAdjust("curated:lxgw")).toBeNull();
  expect(readerFontSizeAdjust(`user:${"a".repeat(64)}`)).toBeNull();
  expect(readerFontSizeAdjust("system:Georgia", () => 0.481)).toBe(0.546);
  expect(readerFontSizeAdjust("system:Georgia", () => null)).toBeNull();
});

test("a face with tiny small letters is enlarged by a quarter at most", () => {
  expect(readerFontSizeAdjust("system:Zapfino", () => 0.2)).toBe(0.25);
});
