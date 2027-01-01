import { expect, test } from "bun:test";
import type { BookTextHit } from "@read-aware/core";
import { wordsAround } from "./open-text-hit";
import { textQueries } from "./text-queries";

test("words are looked for as a book may print them", () => {
  expect(textQueries(" the  pond ")).toEqual(["the pond", "The pond", "THE POND"]);
  expect(textQueries("McCarthy")).toEqual(["McCarthy", "mccarthy", "Mccarthy", "MCCARTHY"]);
  expect(textQueries("don't")).toEqual(["don't", "don’t", "Don't", "Don’t", "DON'T", "DON’T"]);
  expect(textQueries("红楼")).toEqual(["红楼"]);
});

test("too few letters are not looked for through whole books", () => {
  expect(textQueries("th")).toEqual([]);
  expect(textQueries("楼")).toEqual([]);
  expect(textQueries("  ")).toEqual([]);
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
