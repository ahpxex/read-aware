/**
 * foliate-compatible books for plain text and single-file HTML, assembled
 * through `document-book.ts` like the other documents the engine does not parse.
 */
import { decodeTextBook } from "@read-aware/core";
import { parseHTML } from "@foliate/epub-document";
import { declaredEntryText } from "@foliate/entry-text";
import { inferBookLanguage } from "./book-language";
import { assembleBook, splitHtmlBody, stripExtension, type BuiltSection } from "./document-book";
import type { FoliateBook } from "./foliate-engine";
import { escapeHtml } from "./section-document";
import { labelFromOpeningWords, linesToParagraphs, splitTextIntoChapters } from "./text-chapters";

/** Plain text arrives with no styling of its own; give it readable defaults. */
const TEXT_SECTION_STYLE = "p { margin: 0 0 1em; text-indent: 2em; }";

export function buildPlainTextFoliateBook(bytes: Uint8Array, fileName: string): FoliateBook {
  const text = decodeTextBook(bytes);
  const chapters = splitTextIntoChapters(text);
  const built: BuiltSection[] = chapters.map((chapter, index) => ({
    id: `text-${index}`,
    title: chapter.title,
    // An untitled run (the text before the first heading, or a synthesized
    // chunk) still deserves a readable TOC entry rather than a bare number.
    label: chapter.title ?? labelFromOpeningWords(chapter.lines),
    html: linesToParagraphs(chapter.lines)
      .map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
      .join(""),
  }));

  return assembleBook(built, {
    title: stripExtension(fileName),
    language: inferBookLanguage(text) ?? "und",
    sectionStyle: TEXT_SECTION_STYLE,
  });
}

export function buildHtmlFoliateBook(bytes: Uint8Array, fileName: string): FoliateBook {
  // In the encoding it says it is in when that is so, and else as plain text is read.
  let doc = parseHTML(declaredEntryText(bytes) ?? decodeTextBook(bytes));
  // A page of frames has its text where browsers without them look for it.
  const unframed = doc.body?.localName === "frameset" ? doc.querySelector("noframes")?.textContent : null;
  if (unframed) doc = parseHTML(unframed);
  const title = doc.querySelector("title")?.textContent?.trim();
  const author = doc.querySelector('meta[name="author" i]')?.getAttribute("content")?.trim();
  const language =
    doc.documentElement.getAttribute("lang")?.trim() || inferBookLanguage(doc.body.textContent ?? "") || "und";

  return assembleBook(splitHtmlBody(doc), {
    title: title || stripExtension(fileName),
    author: author || undefined,
    language,
    // The document's own <style> rules travel with each section so a styled
    // article keeps looking like itself.
    sectionStyle: Array.from(doc.querySelectorAll("style"))
      .map((style) => style.textContent ?? "")
      .join("\n"),
  });
}
