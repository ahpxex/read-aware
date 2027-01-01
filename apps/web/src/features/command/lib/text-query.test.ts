import { expect, test } from "bun:test";
import type { BookTextHit } from "@read-aware/core";
import { wordsAround } from "./open-text-hit";
import { textQuery } from "./text-query";

test("words are looked for as typed, with the spaces between them made one", () => {
  expect(textQuery(" the  pond ")).toBe("the pond");
  expect(textQuery("McCarthy")).toBe("McCarthy");
  expect(textQuery("红楼")).toBe("红楼");
});

test("too few letters are not looked for through whole books", () => {
  expect(textQuery("th")).toBeNull();
  expect(textQuery("楼")).toBeNull();
  expect(textQuery("  ")).toBeNull();
});

const hit = (text: string, offset: number, length: number): BookTextHit => {
  const start = Math.max(0, offset - 160);
  const end = Math.min(text.length, offset + length + 160);
  return {
    bookId: "b",
    chapterIndex: 0,
    offset,
    match: "exact",
    snippet: `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`,
  };
};

test("the place is named by the words around the match, letter for letter as in the book", () => {
  const text = `${"Lorem ipsum dolor. ".repeat(20)}He saw the pond again. ${"Sit amet. ".repeat(40)}`;
  const offset = text.indexOf("pond");
  const words = wordsAround(hit(text, offset, 4), "POND");
  expect(words).toContain("He saw the pond again.");
  expect(text.indexOf(words)).toBe(offset - 48);
  // At the very beginning and end of a chapter there is less around it.
  expect(wordsAround(hit("The pond.", 4, 4), "pond")).toBe("The pond.");
});

test("a character of two units is not cut in two", () => {
  const text = `${"𠮷".repeat(200)}a pond${"𠮷".repeat(200)}`;
  const words = wordsAround(hit(text, text.indexOf("pond"), 4), "pond");
  expect(text).toContain(words);
  expect(words.isWellFormed()).toBe(true);
});
