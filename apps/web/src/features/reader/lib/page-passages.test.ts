import { afterAll, beforeAll, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { createInset } from "@foliate/insets";
import { pagePassages, passageRange } from "./page-passages";

const dom = new JSDOM();
const saved = new Map(
  ["Node", "NodeFilter", "Range"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
);
beforeAll(() => {
  for (const key of saved.keys())
    Object.defineProperty(globalThis, key, { configurable: true, value: Reflect.get(dom.window, key) });
});
afterAll(() => {
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  dom.window.close();
});
const documentWith = (html: string) => new dom.window.DOMParser().parseFromString(html, "text/html");
const passagesOf = (html: string) => pagePassages(documentWith(html)).map(({ text, kind }) => [kind, text]);

test("a page is its paragraphs, headings, items and cells, in order", () => {
  expect(
    passagesOf(`<h2>One</h2><p>Two <em>and</em>
      a half.</p><ul><li>Three<ul><li>Four</li></ul></li></ul><table><tr><td>Five</td><th>Six</th></tr></table>`),
  ).toEqual([
    ["heading", "One"],
    ["paragraph", "Two and a half."],
    ["item", "Three"],
    ["item", "Four"],
    ["cell", "Five"],
    ["cell", "Six"],
  ]);
});

test("what is no prose is left alone", () => {
  expect(passagesOf("<pre>code()</pre><p>* * *</p><p>12</p><nav><p>Contents</p></nav><p>Text</p>")).toEqual([
    ["paragraph", "Text"],
  ]);
});

test("the language is the nearest one declared", () => {
  const doc = documentWith('<div lang="fr"><p>Oui</p><p lang="de">Ja</p></div><p>Yes</p>');
  expect(pagePassages(doc).map(({ language }) => language)).toEqual(["fr", "de", undefined]);
});

test("a chapter set as one block is cut at its line breaks, and a short block is not", () => {
  const line = "A line of about sixty characters, as a badly made book has it";
  const long = passagesOf(`<div>${Array.from({ length: 40 }, () => line).join("<br><br>")}</div>`);
  expect(long.length).toBeGreaterThan(5);
  expect(long.every(([, text]) => text!.length < 700)).toBe(true);
  expect(long.reduce((sum, [, text]) => sum + text!.split("A line").length - 1, 0)).toBe(40);
  expect(passagesOf("<p>One<br>two</p>")).toHaveLength(1);
});

test("words are found on the page where they stand in the text, across elements and white space", () => {
  const doc = documentWith("<p>  The <b>black</b>\n   hole   ate <i>it</i>.</p>");
  const [passage] = pagePassages(doc);
  expect(passage!.text).toBe("The black hole ate it.");
  const words = (word: string) => {
    const start = passage!.text.indexOf(word);
    return passageRange(passage!, start, start + word.length)
      ?.toString()
      .replace(/\s+/g, " ");
  };
  expect(["The", "black hole", "hole", "it", "ate it."].map(words)).toEqual([
    "The",
    "black hole",
    "hole",
    "it",
    "ate it.",
  ]);
  doc.querySelector("b")!.remove();
  expect(words("black")).toBeUndefined();
});

test("content already on the page is no text of it", () => {
  const doc = documentWith("<p>One</p><p>Two</p>");
  const before = pagePassages(doc).map(({ text }) => text);
  for (const paragraph of doc.querySelectorAll("p")) {
    const { element, root } = createInset(doc);
    root.append("Uno");
    paragraph.append(element);
  }
  expect(pagePassages(doc).map(({ text }) => text)).toEqual(before);
});
