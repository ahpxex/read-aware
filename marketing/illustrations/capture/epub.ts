/** Makes a plain EPUB 3 of a public-domain text, the way its scene shows it: vertical or not, with its own style. */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";

// The desktop app's own dependency: this directory is no workspace.
export const { strFromU8, strToU8, unzipSync, zipSync } = createRequire(
  join(import.meta.dir, "../../../apps/desktop/package.json"),
)("fflate") as typeof import("../../../apps/desktop/node_modules/fflate");

export interface Chapter {
  title: string;
  /** What stands in the body, as XHTML. */
  body: string;
}

export interface Book {
  title: string;
  author: string;
  language: string;
  /** Set in columns read from right to left, as its publisher would ask. */
  vertical?: boolean;
  css?: string;
  chapters: Chapter[];
  /** Pictures by the name the text calls them by. */
  images?: Record<string, Uint8Array>;
  /** The name among `images` of the picture on the front. */
  cover?: string;
}

export const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const mediaType = (name: string) =>
  name.endsWith(".png") ? "image/png" : name.endsWith(".gif") ? "image/gif" : "image/jpeg";

export function epub(book: Book): Uint8Array {
  const { title, author, language, vertical, css = "", chapters, images = {}, cover } = book;
  const page = (name: string, body: string) =>
    `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${language}" xml:lang="${language}"><head><title>${escape(name)}</title><link rel="stylesheet" href="style.css"/></head><body>${body}</body></html>`;
  const names = chapters.map((_, index) => `chapter-${index + 1}.xhtml`);
  const id = createHash("sha256").update(`${language}/${author}/${title}`).digest("hex").slice(0, 32);
  const items = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="css" href="style.css" media-type="text/css"/>`,
    ...names.map((name, index) => `<item id="c${index}" href="${name}" media-type="application/xhtml+xml"/>`),
    ...Object.keys(images).map(
      (name, index) =>
        `<item id="i${index}" href="${name}" media-type="${mediaType(name)}"${name === cover ? ' properties="cover-image"' : ""}/>`,
    ),
  ];
  const text: Record<string, string> = {
    mimetype: "application/epub+zip",
    "META-INF/container.xml": `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    "style.css": `${vertical ? "html { writing-mode: vertical-rl; }\n" : ""}${css}`,
    "nav.xhtml": page(
      title,
      `<nav epub:type="toc"><ol>${chapters.map((chapter, index) => `<li><a href="${names[index]}">${escape(chapter.title)}</a></li>`).join("")}</ol></nav>`,
    ),
    "book.opf": `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">readaware-picture-${id}</dc:identifier><dc:title>${escape(title)}</dc:title><dc:creator>${escape(author)}</dc:creator><dc:language>${language}</dc:language><meta property="dcterms:modified">2026-12-29T00:00:00Z</meta></metadata><manifest>${items.join("")}</manifest><spine${vertical ? ' page-progression-direction="rtl"' : ""}>${names.map((_, index) => `<itemref idref="c${index}"/>`).join("")}</spine></package>`,
  };
  chapters.forEach((chapter, index) => {
    text[names[index]!] = page(chapter.title, chapter.body);
  });
  return zipSync({
    ...Object.fromEntries(Object.entries(text).map(([name, content]) => [name, strToU8(content)])),
    ...images,
  });
}
