import { expect, test } from "bun:test";
import { mainTitle, matchShelfBook } from "./book-matching";

const shelf = [
  { id: "dune", title: "Dune", author: "Frank Herbert" },
  { id: "dune-messiah", title: "Dune Messiah", author: "Frank Herbert" },
  { id: "design", title: "简约至上：交互式设计四策略", author: "Giles Colborne" },
  { id: "deep", title: "深度工作", author: "卡尔·纽波特" },
  { id: "emma-1", title: "Emma", author: "Jane Austen" },
  { id: "emma-2", title: "Emma", author: "Someone Else" },
  { id: "untitled-author", title: "Walden", author: null },
];

test("decorated titles and reordered or bracketed authors find their book", () => {
  expect(matchShelfBook({ title: "Dune (Dune Chronicles, Book 1)", authors: ["Herbert, Frank"] }, shelf)).toBe("dune");
  expect(
    matchShelfBook(
      { title: "简约至上:交互式设计四策略 (图灵交互设计丛书 )", authors: ["科尔伯恩(Giles Colborne)"] },
      shelf,
    ),
  ).toBe("design");
  expect(
    matchShelfBook(
      {
        title: "深度工作（麻省理工博士教你保持专注的深度工作法，让你的忙碌真正转化为生产能力！）",
        authors: ["[美]卡尔·纽波特"],
      },
      shelf,
    ),
  ).toBe("deep");
  expect(matchShelfBook({ title: "Walden: or, Life in the Woods", authors: ["Henry David Thoreau"] }, shelf)).toBe(
    "untitled-author",
  );
});

test("a shared title is settled by the author, and left to the user when it cannot be", () => {
  expect(matchShelfBook({ title: "Emma", authors: ["Austen, Jane"] }, shelf)).toBe("emma-1");
  expect(matchShelfBook({ title: "Emma", authors: [] }, shelf)).toBeNull();
  // A different author named on both sides is a different book.
  expect(matchShelfBook({ title: "Dune", authors: ["Somebody Else"] }, shelf)).toBeNull();
  expect(matchShelfBook({ title: "Unknown Book", authors: [] }, shelf)).toBeNull();
  expect(matchShelfBook({ title: "", authors: ["Frank Herbert"] }, shelf)).toBeNull();
});

test("the main title sets aside brackets and subtitles, in any script", () => {
  expect(mainTitle("Sapiens: A Brief History of Humankind")).toBe("sapiens");
  expect(mainTitle("三体（典藏版）")).toBe("三体");
  expect(mainTitle("Ｆｕｌｌｗｉｄｔｈ — Subtitle")).toBe("fullwidth");
  expect(mainTitle("(Only Brackets)")).toBe("onlybrackets");
});
