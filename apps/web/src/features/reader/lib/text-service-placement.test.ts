import { describe, expect, test } from "bun:test";
import { fontFamilies, rootRectToViewport } from "./text-service-placement";

describe("look-up placement", () => {
  test("lists every family in order, unquoted, generics included", () => {
    expect(fontFamilies("Literata, ui-serif, Georgia, serif")).toEqual(["Literata", "ui-serif", "Georgia", "serif"]);
    expect(fontFamilies(`"Noto Serif SC", 'Songti SC', serif`)).toEqual(["Noto Serif SC", "Songti SC", "serif"]);
    expect(fontFamilies("Georgia")).toEqual(["Georgia"]);
  });

  test("a comma inside a quoted family name does not split it", () => {
    expect(fontFamilies('"Foo, Bar", serif')).toEqual(["Foo, Bar", "serif"]);
  });

  test("an empty list names nothing", () => {
    expect(fontFamilies("")).toEqual([]);
    expect(fontFamilies(" , ")).toEqual([]);
  });

  test("moves a reader-root rect into viewport coordinates", () => {
    expect(
      rootRectToViewport({ left: 10, top: 20, width: 30, height: 40 }, { left: 100, top: 50, width: 800, height: 600 }),
    ).toEqual({ left: 110, top: 70, width: 30, height: 40 });
  });
});
