import { describe, expect, test } from "bun:test";
import { decadeOf, languageOf, named, shelfGroups } from "./groups";

const labels = (memberships: { label: string }[]) => memberships.map(({ label }) => label);

describe("what group a value is", () => {
  test("a name is one group however it is spaced or cased", () => {
    expect(named("Penguin  Books ")).toEqual([{ id: "penguin books", label: "Penguin Books" }]);
    expect(named("PENGUIN BOOKS")[0]!.id).toBe(named("Penguin Books")[0]!.id);
    for (const nothing of [undefined, null, "", "  ", 3, ["a"]]) expect(named(nothing)).toEqual([]);
  });

  test("a language is told whatever region or script its tag carries, in the reader's own words", () => {
    for (const tag of ["en", "en-US", "en_GB", "eng", " EN "])
      expect(languageOf(tag, "en")).toEqual([{ id: "en", label: "English" }]);
    expect(labels(languageOf("zh-Hans-CN", "zh-Hans"))).toEqual(["中文"]);
    expect(labels(languageOf("fr", "de"))).toEqual(["Französisch"]);
    // Languages are written small in French and Russian, but a heading begins with a capital.
    expect(labels(languageOf("en", "fr"))).toEqual(["Anglais"]);
    for (const nothing of ["", "und", "UND", "Simplified Chinese!", "123", undefined, 1])
      expect(languageOf(nothing, "en")).toEqual([]);
  });

  test("a date belongs to its decade, named as the reader's language names one", () => {
    expect(decadeOf("1999", "en")).toEqual([{ id: "1990", label: "1990s" }]);
    expect(decadeOf("2008-04-01", "en")[0]!.id).toBe("2000");
    const names = ["zh-Hans", "ja", "de", "fr", "ru", "pt-BR"].map((locale) => decadeOf("1985", locale)[0]!.label);
    expect(names).toEqual(["1980 年代", "1980年代", "1980er", "Années 1980", "1980-е", "Década de 1980"]);
    expect(
      ["1955", "1962", "1978", "1985", "1999", "2003", "2015", "2021"].map((year) => decadeOf(year, "tr")[0]!.label),
    ).toEqual(["1950’ler", "1960’lar", "1970’ler", "1980’ler", "1990’lar", "2000’ler", "2010’lar", "2020’ler"]);
    for (const nothing of ["", "0000", "about 1999", undefined]) expect(decadeOf(nothing, "en")).toEqual([]);
  });
});

describe("the shelf's groups", () => {
  const books = new Map([
    ["a", named("Verso")],
    ["b", named("Ace")],
    ["c", [...named("verso"), ...named("Éditions 10")]],
    ["d", []],
  ]);

  test("by name, by how many they hold, and each with its books", () => {
    const { groups, books: held } = shelfGroups(books, "name", "en");
    expect(labels(groups)).toEqual(["Ace", "Éditions 10", "Verso"]);
    expect(held).toEqual({ a: ["verso"], b: ["ace"], c: ["verso", "éditions 10"], d: [] });
    expect(labels(shelfGroups(books, "most", "en").groups)).toEqual(["Verso", "Ace", "Éditions 10"]);
  });

  test("decades from the newest", () => {
    const decades = new Map([
      ["a", decadeOf("1851", "en")],
      ["b", decadeOf("2020", "en")],
      ["c", decadeOf("1999", "en")],
    ]);
    expect(labels(shelfGroups(decades, "newest", "en").groups)).toEqual(["2020s", "1990s", "1850s"]);
  });
});
