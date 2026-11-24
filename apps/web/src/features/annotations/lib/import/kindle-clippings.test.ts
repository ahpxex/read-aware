import { expect, test } from "bun:test";
import { parseKindleDate } from "./device-dates";
import { looksLikeKindleClippings, parseKindleClippings, splitKindleTitle } from "./kindle-clippings";

// Header lines as Kindles write them (shapes from real exports); passages are our own.
const CLIPPINGS = [
  "﻿简约至上:交互式设计四策略 (图灵交互设计丛书 ) (科尔伯恩(Giles Colborne))",
  "- 您在第 14 页（位置 #305-308）的标注 | 添加于 2019年4月17日星期三 上午8:44:37",
  "",
  "删除不必要的元素",
  "==========",
  "﻿简约至上:交互式设计四策略 (图灵交互设计丛书 ) (科尔伯恩(Giles Colborne))",
  "- 您在位置 #308 的笔记 | 添加于 2019年4月17日星期三 下午8:45:00",
  "",
  "我的看法",
  "==========",
  "Dune (Herbert, Frank)",
  "- Your Highlight on page 27 | Location 419-420 | Added on Tuesday, February 19, 2019 7:32:33 PM",
  "",
  "Fear is the mind-killer.",
  "==========",
  "Dune (Herbert, Frank)",
  "- Your Highlight on page 27 | Location 419-421 | Added on Tuesday, February 19, 2019 7:33:00 PM",
  "",
  "Fear is the mind-killer. Fear is the little-death",
  "==========",
  "Dune (Herbert, Frank)",
  "- Your Bookmark on page 30 | Location 450 | Added on Tuesday, February 19, 2019 7:40:00 PM",
  "",
  "",
  "==========",
  "Dune (Herbert, Frank)",
  "- Your Highlight on Location 500-502 | Added on Wednesday, February 20, 2019 9:00:00 AM",
  "",
  "<You have reached the clipping limit for this item>",
  "==========",
  "Der Zauberberg (Thomas Mann)",
  "- Ihre Markierung bei Position 120-121 | Hinzugefügt am Montag, 4. März 2019 22:08:07",
  "",
  "Erste Zeile",
  "zweite Zeile",
  "==========",
  "知识变现 (萧秋水;剽悍一只猫)",
  "- 您在位置 #315-341的标注 | 添加于 2019年8月3日星期六 上午9:28:38",
  "",
  "粉丝经济",
  "==========",
  "Some Article",
  "- Clip This Article | Added on Monday",
  "",
  "text",
  "==========",
  "",
].join("\r\n");

test("entries read per book, with authors, places and the device's dates", () => {
  const source = parseKindleClippings(CLIPPINGS);
  expect(source.kind).toBe("kindle");
  expect(source.skipped).toEqual({ bookmarks: 1, placeholders: 1, unrecognized: 1 });
  const [design, dune, berg, money] = source.books;
  expect(design.title).toBe("简约至上:交互式设计四策略 (图灵交互设计丛书 )");
  expect(design.authors).toEqual(["科尔伯恩(Giles Colborne)"]);
  // The note at the end of the passage joins the highlight made with it.
  expect(design.annotations).toEqual([
    {
      kind: "note",
      quote: "删除不必要的元素",
      body: "我的看法",
      position: 305,
      createdAt: new Date(2019, 3, 17, 8, 44, 37).toISOString(),
    },
  ]);
  // The extended highlight replaces the one it grew from.
  expect(dune.authors).toEqual(["Herbert, Frank"]);
  expect(dune.annotations).toEqual([
    {
      kind: "highlight",
      quote: "Fear is the mind-killer. Fear is the little-death",
      position: 419,
      createdAt: new Date(2019, 1, 19, 19, 33, 0).toISOString(),
    },
  ]);
  expect(berg.annotations[0]).toMatchObject({ quote: "Erste Zeile\nzweite Zeile", position: 120 });
  expect(berg.annotations[0].createdAt).toBe(new Date(2019, 2, 4, 22, 8, 7).toISOString());
  expect(money.authors).toEqual(["萧秋水", "剽悍一只猫"]);
});

test("a note without its passage stays a note of its own", () => {
  const source = parseKindleClippings(
    [
      "Emma (Jane Austen)",
      "- Your Note on Location 88 | Added on Friday, 5 March 2021 10:00:00",
      "",
      "Lonely note",
      "==========",
    ].join("\n"),
  );
  expect(source.books[0].annotations).toEqual([
    { kind: "note", body: "Lonely note", position: 88, createdAt: new Date(2021, 2, 5, 10, 0, 0).toISOString() },
  ]);
});

test("a file without clippings is not mistaken for an empty one", () => {
  expect(() => parseKindleClippings("just some text\n==========\n")).toThrow(
    expect.objectContaining({ code: "annotations/import-unrecognized" }),
  );
  expect(looksLikeKindleClippings(CLIPPINGS)).toBe(true);
  expect(looksLikeKindleClippings("return {}")).toBe(false);
});

test("titles keep earlier parentheses; the author is the last group, nested or full-width", () => {
  expect(splitKindleTitle("Foo (2nd ed.) (Ann Lee)")).toEqual({ title: "Foo (2nd ed.)", authors: ["Ann Lee"] });
  expect(splitKindleTitle("三体（刘慈欣）")).toEqual({ title: "三体", authors: ["刘慈欣"] });
  expect(splitKindleTitle("No Author")).toEqual({ title: "No Author", authors: [] });
});

test("dates are read only where day and month are certain", () => {
  expect(parseKindleDate("添加于 2019年4月17日星期三 下午12:05:00")).toBe(new Date(2019, 3, 17, 12, 5).toISOString());
  expect(parseKindleDate("作成日: 2020年1月2日木曜日 午前0:10:00")).toBe(new Date(2020, 0, 2, 0, 10).toISOString());
  expect(parseKindleDate("Ajouté le lundi 4 mars 2019 22:08:07")).toBe(new Date(2019, 2, 4, 22, 8, 7).toISOString());
  expect(parseKindleDate("Añadido el lunes, 4 de marzo de 2019 22:08:07")).toBe(
    new Date(2019, 2, 4, 22, 8, 7).toISOString(),
  );
  // Numeric day/month order is not knowable; an impossible day is no date.
  expect(parseKindleDate("Added on 04/03/2019 10:00")).toBeUndefined();
  expect(parseKindleDate("Added on Monday, February 30, 2019 10:00:00 AM")).toBeUndefined();
  expect(parseKindleDate("Added on Monday, May 3, 2100 10:00:00 AM")).toBeUndefined();
});

test("a note keeps the passage it was written on after that highlight is extended", () => {
  const entry = (meta: string, text: string) => ["Emma (Jane Austen)", meta, "", text, "=========="].join("\n");
  const source = parseKindleClippings(
    [
      entry("- Your Highlight on Location 477-480 | Added on Friday, 5 March 2021 10:00:00", "Short passage."),
      entry("- Your Note on Location 480 | Added on Friday, 5 March 2021 10:01:00", "On the short one"),
      entry(
        "- Your Highlight on Location 475-483 | Added on Friday, 5 March 2021 10:05:00",
        "Before. Short passage. After.",
      ),
    ].join("\n"),
  );
  expect(source.books[0].annotations.map(({ kind, quote, body }) => ({ kind, quote, body }))).toEqual([
    { kind: "highlight", quote: "Before. Short passage. After.", body: undefined },
    { kind: "note", quote: "Short passage.", body: "On the short one" },
  ]);
});
