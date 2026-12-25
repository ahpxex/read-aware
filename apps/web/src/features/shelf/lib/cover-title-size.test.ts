import { expect, test } from "bun:test";
import { coverTitleSize } from "./cover-title-size";

/** The title's size in px on a cover `width` px wide. */
function sizeOn(width: number, title: string): number {
  const [, least, share, most] = /^clamp\(([\d.]+)rem, ([\d.]+)cqi, ([\d.]+)rem\)$/.exec(coverTitleSize(title))!;
  return Math.min(Number(most) * 16, Math.max(Number(least) * 16, (Number(share) / 100) * width));
}

test("a long word fits on one line of a phone's cover, and keeps the usual size on a wide one", () => {
  const title = "Refactoring: Improving the Design of Existing Code";
  expect(sizeOn(113, title)).toBeLessThan(14);
  expect(sizeOn(113, title) * "Refactoring:".length * 0.55).toBeLessThan(113 * 0.8);
  expect(sizeOn(160, "Refactoring")).toBe(16);
});

test("a long Cyrillic word, wider than a Latin one of as many letters, fits as well", () => {
  // Its letters measure 0.61 em on average in the display serif.
  expect(sizeOn(118, "Преступление и наказание") * "Преступление".length * 0.61).toBeLessThan(118 * 0.8);
});

test("a title of short words keeps the usual size however narrow the cover", () => {
  expect(sizeOn(96, "Pale Fire")).toBe(16);
});

test("a title written without spaces breaks where it likes, and is not shrunk for it", () => {
  expect(sizeOn(113, "卡拉马佐夫兄弟全集与作家日记选")).toBe(16);
});

test("a file name for a title stays readable", () => {
  expect(sizeOn(96, "averyveryverylongfilenamewithoutanyspaces")).toBe(10);
});
