/** A small Chinese book set in vertical columns, read from right to left, as its publisher asks. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";

export const VERTICAL_BOOK = {
  title: "定風波",
  author: "蘇軾",
  /** One paragraph, in one column at any size a test's window has. */
  verse: "莫聽穿林打葉聲，何妨吟嘯且徐行。",
} as const;

const xhtml = (body: string) =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="zh-Hant"><head><title>${VERTICAL_BOOK.title}</title><style>html { writing-mode: vertical-rl; }</style></head><body>${body}</body></html>`;

/** Writes the book into `dir` and returns its path. */
export function writeVerticalBook(dir: string): string {
  const files = {
    mimetype: "application/epub+zip",
    "META-INF/container.xml": `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    "book.opf": `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" unique-identifier="uid" version="3.0"><metadata><dc:identifier id="uid">vertical-book</dc:identifier><dc:title>${VERTICAL_BOOK.title}</dc:title><dc:creator>${VERTICAL_BOOK.author}</dc:creator><dc:language>zh-Hant</dc:language></metadata><manifest><item id="text" href="text.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine page-progression-direction="rtl"><itemref idref="text"/></spine></package>`,
    "nav.xhtml": xhtml(`<nav epub:type="toc"><ol><li><a href="text.xhtml">${VERTICAL_BOOK.title}</a></li></ol></nav>`),
    "text.xhtml": xhtml(
      `<h1>${VERTICAL_BOOK.title}</h1><p>${VERTICAL_BOOK.verse}</p><p>竹杖芒鞋輕勝馬，誰怕？一蓑煙雨任平生。</p>`,
    ),
  };
  const path = join(dir, `${VERTICAL_BOOK.title}.epub`);
  writeFileSync(path, zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)]))));
  return path;
}
