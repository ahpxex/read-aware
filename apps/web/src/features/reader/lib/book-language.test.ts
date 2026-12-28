import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import {
  detectBookLanguage,
  inferBookLanguage,
  isAlphabeticLanguage,
  isAlphabeticText,
  normalizeBookLanguage,
} from "./book-language";
import { markReaderScript } from "./reader-document-layout";
import type { FoliateBook } from "./foliate-engine";

test("language keys group regional editions and reject missing/invalid languages", () => {
  for (const [tag, language] of [
    ["zh-Hans-CN", "zh"],
    ["zh_TW", "zh"],
    ["en-GB", "en"],
    ["fr-CA", "fr"],
    ["ja", "ja"],
  ]) {
    expect(normalizeBookLanguage(tag)).toBe(language);
  }
  for (const invalid of [null, "", "und", "mul", "zxx", "en<script>"])
    expect(normalizeBookLanguage(invalid)).toBeNull();
});

test("metadata decides the book language without reading or following quotations", async () => {
  let reads = 0;
  const book: FoliateBook = {
    metadata: { language: ["en-US", "zh"] },
    sections: [
      {
        id: "chapter",
        size: 1,
        load: () => "",
        createDocument: () => {
          reads++;
          throw Error("must not read");
        },
      },
    ],
  };
  expect(await detectBookLanguage(book)).toBe("en");
  expect(reads).toBe(0);
  expect(await detectBookLanguage({ ...book, metadata: { language: "fr" } })).toBe("fr");
});

test("missing metadata falls back to document language, then bounded script evidence", async () => {
  const html = new JSDOM('<html lang="de-DE"><body>Ein deutsches Buch.</body></html>');
  try {
    const book: FoliateBook = {
      sections: [{ id: "one", size: 1, load: () => "", createDocument: () => html.window.document }],
    };
    expect(await detectBookLanguage(book)).toBe("de");
    html.window.document.documentElement.removeAttribute("lang");
    html.window.document.body.textContent = "这是一本中文书，我们在阅读时使用自己喜欢的字体。".repeat(8);
    expect(await detectBookLanguage(book)).toBe("zh");
    html.window.document.body.textContent = "Un livre français sans indication de langue.".repeat(8);
    expect(await detectBookLanguage(book)).toBe("und");
  } finally {
    html.window.close();
  }
  expect(inferBookLanguage("日本語の本を読みます。ひらがなとカタカナがあります。".repeat(5))).toBe("ja");
  expect(inferBookLanguage("이 책은 한국어로 쓰여 있습니다. 편안하게 읽을 수 있습니다.".repeat(5))).toBe("ko");
});

test("alphabets are told from the language and from the text", () => {
  for (const language of ["en", "de-AT", "ru", "el", "pt_BR", "vi"]) expect(isAlphabeticLanguage(language)).toBe(true);
  for (const language of ["zh-Hans", "ja", "ko", "ar", "th", "und", "", undefined])
    expect(isAlphabeticLanguage(language)).toBe(false);
  expect(isAlphabeticText("It is easy to explain how to delete a variable.")).toBe(true);
  expect(isAlphabeticText("汤姆和戴维小时候同住一间卧室，他也一直在他们的公司 IDEO 工作。")).toBe(false);
  expect(isAlphabeticText("第一章")).toBeNull();
});

test("a document is marked by what it is written in, whatever language it declares", () => {
  const marked = (html: string, attribute = "data-ra-alphabetic") => {
    const page = new JSDOM(html);
    // jsdom has the walker, its constants live on its own window.
    const globals = globalThis as { NodeFilter?: unknown };
    const before = globals.NodeFilter;
    globals.NodeFilter = page.window.NodeFilter;
    try {
      markReaderScript(page.window.document);
      return page.window.document.documentElement.hasAttribute(attribute);
    } finally {
      globals.NodeFilter = before;
      page.window.close();
    }
  };
  const chinese = "这是一本中文书，我们在阅读时使用自己喜欢的字体。".repeat(4);
  const english = "It is easy to explain how to delete an instance variable. ".repeat(4);
  expect(marked(`<html lang="en"><body><p>${chinese}</p></body></html>`)).toBe(false);
  expect(marked(`<html lang="zh"><body><p>${english}</p></body></html>`)).toBe(true);
  // Listings do not make a Chinese chapter an English one.
  expect(marked(`<html><body><pre>${english.repeat(8)}</pre><p>${chinese}</p></body></html>`)).toBe(false);
  // Too little text to tell: the declared language decides.
  expect(marked(`<html lang="en"><body><h1>Part I</h1></body></html>`)).toBe(true);
  expect(marked(`<html lang="zh"><body><h1>第一部</h1></body></html>`)).toBe(false);
  // Chinese takes its own punctuation; Japanese and English pages do not.
  const han = (html: string) => marked(html, "data-ra-han");
  expect(han(`<html lang="en"><body><p>${chinese}</p></body></html>`)).toBe(true);
  expect(han(`<html lang="zh"><body><h1>第一部</h1></body></html>`)).toBe(true);
  expect(han(`<html lang="zh"><body><p>${english}</p></body></html>`)).toBe(false);
  expect(
    han(`<html><body><p>${"これは日本語の本です。漢字とかなが混ざっています。".repeat(3)}</p></body></html>`),
  ).toBe(false);
});
