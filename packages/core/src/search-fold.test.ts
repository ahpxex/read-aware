import { expect, test } from "bun:test";
import { foldCase, foldForSearch } from "./search-fold";

test("the four i's of Turkish are one letter, whatever the system's language", () => {
  expect(foldForSearch("İstanbul")).toBe(foldForSearch("istanbul"));
  expect(foldForSearch("IŞIK")).toBe(foldForSearch("ışık"));
  expect(foldForSearch("Işık")).toBe(foldForSearch("IŞIK"));
  expect(foldForSearch("INTRODUCTION")).toBe("introduction");
  // Typed as I and a combining dot, as some keyboards and file systems have it.
  expect(foldForSearch("I\u0307stanbul")).toBe("istanbul");
});

test("full-width letters and ligatures are plain ones", () => {
  expect(foldForSearch("ＡＢＣ ﬁn")).toBe("abc fin");
});

test("folding case alone keeps every index", () => {
  for (const text of ["İIıi", "Ünlü ÇOCUK", "𝐀 ẞ Ǆ ﬁ İ", "Ωmega ΑΣ"]) expect(foldCase(text)).toHaveLength(text.length);
});
