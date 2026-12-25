import { expect, test } from "bun:test";
import { quotePassage } from "./quote-passage";

test("a passage is quoted, unless the book's own marks already quote it", () => {
  expect(quotePassage("It is a truth universally acknowledged")).toBe("“It is a truth universally acknowledged”");
  for (const dialogue of ["“You want to tell me.”", "“No,” said he, “I had not.”", "„Nein.“", "« Non. »", "「何？」"])
    expect(quotePassage(dialogue)).toBe(dialogue);
});

test("marks at one end only leave the passage to be quoted whole", () => {
  expect(quotePassage("“But it is,” returned she")).toBe("““But it is,” returned she”");
});
