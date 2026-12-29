import { expect, test } from "bun:test";
import { offScaleSizes } from "./check-type-scale";

test("a size outside the scale is found behind variants and with a line height", () => {
  expect(offScaleSizes("sm:text-[13px] font-medium !text-xs max-sm:text-xl/7 text-[0.9375rem] text-5xl")).toEqual([
    "text-[13px]",
    "text-xs",
    "text-xl/7",
    "text-[0.9375rem]",
    "text-5xl",
  ]);
});

test("the scale, and text classes that are not sizes, are not", () => {
  expect(
    offScaleSizes(
      "text-eyebrow text-caption text-label text-sm text-base text-lg text-2xl text-3xl text-fg text-[var(--x)] text-xs-note",
    ),
  ).toEqual([]);
});
