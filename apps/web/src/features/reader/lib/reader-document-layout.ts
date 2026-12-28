import type { Book, ResolvedNavigation } from "@foliate/book";
import { LayoutWindow } from "@foliate/paginator-window";
import type { ChapterMap } from "@foliate/chapter-map";
import { inferBookLanguage, isAlphabeticLanguage, isAlphabeticText, normalizeBookLanguage } from "./book-language";

const chapterBlocks = "h1, h2, h3, h4, h5, h6, p, section, article, div";
type ChapterStarts = ReadonlyMap<number, readonly ResolvedNavigation[]>;

/** Block-level tags: each opens a new run of reading text (from foliate's tts.js). */
export const READER_BLOCK_TAGS: ReadonlySet<string> = new Set([
  "article",
  "aside",
  "audio",
  "blockquote",
  "caption",
  "details",
  "dialog",
  "div",
  "dl",
  "dt",
  "dd",
  "figure",
  "footer",
  "form",
  "figcaption",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "li",
  "main",
  "math",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "tr",
]);

export type SectionBlocks = {
  /** Offsets into `body.textContent` where a block of text can begin, ascending and unique. */
  blocks: number[];
  /** The offsets among them that open a heading, with its level (1-6). */
  headings: { offset: number; level: number }[];
};

/**
 * Where the blocks of a section document begin, as offsets into
 * `body.textContent`, the same string text extraction stores. A block element
 * marks an offset when it opens and when it closes (text after a nested block
 * is a block of its own), and so does a line break. An offset that opens no
 * text is harmless: it coincides with the next one.
 */
export function readSectionBlocks(body: Element): SectionBlocks {
  const blocks = new Set<number>();
  const headings = new Map<number, number>();
  let offset = 0;
  const isBlock = (node: Node) =>
    node.nodeType === 1 && READER_BLOCK_TAGS.has((node as Element).localName.toLowerCase());
  let node: Node | null = body.firstChild;
  while (node) {
    if (node.nodeType === 3 || node.nodeType === 4) offset += node.nodeValue?.length ?? 0;
    else if (node.nodeType === 1) {
      const name = (node as Element).localName.toLowerCase();
      if (name === "br" || READER_BLOCK_TAGS.has(name)) blocks.add(offset);
      const level = /^h([1-6])$/.exec(name)?.[1];
      // The outermost heading with text at an offset names it; an empty one is only an anchor.
      if (level && !headings.has(offset) && node.textContent?.trim()) headings.set(offset, Number(level));
    }
    if (node.nodeType === 1 && node.firstChild) {
      node = node.firstChild;
      continue;
    }
    // Leave every element that ends here, marking where a block closes.
    while (node && node !== body) {
      if (isBlock(node)) blocks.add(offset);
      if (node.nextSibling) break;
      node = node.parentNode;
    }
    node = node && node !== body ? node.nextSibling : null;
  }
  return {
    blocks: [...blocks].sort((a, b) => a - b),
    headings: [...headings].map(([at, level]) => ({ offset: at, level })).sort((a, b) => a.offset - b.offset),
  };
}

export function readerChapterBlock(target: Node): Element | null {
  const element = target.nodeType === 1 ? (target as Element) : target.parentElement;
  return element?.closest(chapterBlocks) ?? element;
}

/** The chapter map's starts, grouped by spine section for the paginator. Zero
 * (and an omitted anchor) means the start of a source document; it is kept, or
 * unrelated chapters merge into one ever-growing scroll view. Fixed layouts
 * have pages, not chapter windows. */
export function readerChapterStarts(book: Pick<Book, "rendition">, map: ChapterMap): ChapterStarts {
  const starts = new Map<number, ResolvedNavigation[]>();
  if (book.rendition?.layout === "pre-paginated") return starts;
  for (const { target } of map.chapters) {
    const group = starts.get(target.index) ?? [];
    group.push(target);
    starts.set(target.index, group);
  }
  return starts;
}

export function markReaderChapterStarts(doc: Document, index: number, starts: ChapterStarts): void {
  for (const { anchor } of starts.get(index) ?? []) {
    const target = typeof anchor === "function" ? anchor(doc) : anchor;
    if (!target || typeof target === "number") continue;
    const node = "startContainer" in target ? target.startContainer : target;
    // Keep a standalone empty anchor with its following heading. Moving only
    // the heading to a new column leaves TOC navigation on the previous page.
    const block = readerChapterBlock(node);
    if (!block || block === doc.body || !doc.body.contains(block)) continue;
    const before = doc.createRange();
    before.selectNodeContents(doc.body);
    before.setEndBefore(block);
    const hasPrevious =
      !!before.toString().trim() ||
      Array.from(doc.body.querySelectorAll("img, svg, video, canvas")).some(
        (image) => !!(image.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING),
      );
    block.setAttribute("data-ra-chapter-start", hasPrevious ? "next" : "first");
  }
}

const mediaElements = "img, svg, video, canvas";

/** Publisher glyph substitutes ("补字图" images standing in for a rare
 * character) and inline icons share a line with real text; the reader
 * stylesheet's block illustration treatment would tear the sentence into
 * centered strips and discard their em-based sizing (height: 1em,
 * vertical-align). Media on a text line is marked with data-ra-inline-media
 * so the publisher's CSS governs it; standalone artwork keeps the block
 * rules. Runs on load like the other markers and stays idempotent. */
export function markReaderInlineMedia(doc: Document): void {
  const win = doc.defaultView;
  if (!win || !doc.body) return;
  const styles = new Map<Element, CSSStyleDeclaration>();
  const style = (el: Element) => {
    let value = styles.get(el);
    if (!value) {
      value = win.getComputedStyle(el);
      styles.set(el, value);
    }
    return value;
  };
  const inlineLevel = (el: Element) => {
    const display = style(el).display;
    return display === "contents" || display.startsWith("inline") || display.startsWith("ruby");
  };
  for (const el of doc.body.querySelectorAll(mediaElements)) {
    if (el.parentElement?.closest("svg")) {
      el.removeAttribute("data-ra-inline-media");
      continue;
    }
    // The containing block: nearest ancestor outside the element's own inline
    // formatting context (display: contents generates no box, so it is not one).
    let block: Element | null = el.parentElement;
    while (block && block !== doc.body && inlineLevel(block)) block = block.parentElement;
    let inline = false;
    if (block) {
      // Split the block's inline flow at line boundaries — <br> and nested
      // non-inline-level boxes — and check whether the segment containing the
      // media element carries non-whitespace text.
      let segment = 0;
      let mediaSegment = -1;
      let hasText = false;
      let done = false;
      const boundary = () => {
        if (mediaSegment < 0) {
          segment++;
          hasText = false;
        } else done = true;
      };
      const visit = (parent: Element) => {
        for (const node of parent.childNodes) {
          if (done) return;
          if (node.nodeType === Node.TEXT_NODE) {
            // Text inside media (svg glyphs, video fallback) or script/style
            // is not line text; trim() also drops bare &nbsp; runs.
            if (!node.parentElement?.closest("svg, video, canvas, script, style") && node.textContent?.trim()) {
              hasText = true;
              if (segment === mediaSegment) inline = true;
            }
            continue;
          }
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          const element = node as Element;
          if (element === el) {
            mediaSegment = segment;
            inline = hasText;
          } else if (
            element.tagName === "BR" ||
            (!element.matches(`${mediaElements}, script, style`) && !inlineLevel(element))
          ) {
            boundary();
          } else if (!element.matches(mediaElements)) {
            // Inline-level content joins the line; other media are line
            // participants themselves, not boundaries.
            visit(element);
          }
        }
      };
      visit(block);
    }
    el.toggleAttribute("data-ra-inline-media", inline);
  }
}

/** Enough text to tell what a document is written in. */
const SCRIPT_SAMPLE_LENGTH = 2048;

/**
 * Marks a document written in an alphabet, whose lines and headings the reader
 * stylesheet sets closer. Told from the text itself: books are published with
 * the wrong language often enough (a converter's default "en" on a Chinese
 * novel), and each document may be in its own. The declared language decides
 * only where there is too little text, as on a title page.
 */
export function markReaderScript(doc: Document): void {
  if (!doc.body) return;
  let sample = "";
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && sample.length < SCRIPT_SAMPLE_LENGTH; node = walker.nextNode()) {
    // Code is in Latin letters whatever the prose around it is.
    if (!node.parentElement?.closest("script, style, pre, code, kbd, samp, math, svg")) sample += node.nodeValue ?? "";
  }
  // One piece of text may be a whole chapter; both marks go by the same opening.
  sample = sample.slice(0, SCRIPT_SAMPLE_LENGTH);
  const root = doc.documentElement;
  root.toggleAttribute(
    "data-ra-alphabetic",
    isAlphabeticText(sample) ?? isAlphabeticLanguage(root.lang || root.getAttribute("xml:lang")),
  );
  // Too little text for its script to show: the declared language decides here too.
  const enough = (sample.match(/\p{Letter}/gu)?.length ?? 0) >= 20;
  const language = enough
    ? inferBookLanguage(sample)
    : normalizeBookLanguage(root.lang || root.getAttribute("xml:lang"));
  root.toggleAttribute("data-ra-han", language === "zh");
}

/** Paragraphs enough to tell how a document is set. */
const ALIGNMENT_SAMPLE = 12;

/**
 * Mark a document whose paragraphs are justified, by its publisher or by the
 * reader's setting: a stylesheet cannot ask, and only such text is hyphenated.
 * Called after each stylesheet, as the setting may have changed.
 */
export function markReaderJustified(doc: Document): void {
  const win = doc.defaultView;
  if (!win || !doc.body) return;
  let paragraphs = 0;
  let justified = 0;
  for (const p of doc.body.getElementsByTagName("p")) {
    if ((p.textContent?.length ?? 0) < 80) continue;
    if (win.getComputedStyle(p).textAlign === "justify") justified += 1;
    paragraphs += 1;
    if (paragraphs === ALIGNMENT_SAMPLE) break;
  }
  doc.documentElement.toggleAttribute("data-ra-justified", justified * 2 > paragraphs);
}

const scriptOrGraphic = "sup, sub, rt, rp, svg, math, pre, code, kbd, samp";

/** Keep publisher emphasis and larger type, but do not let malformed relative
 * sizes make reading text microscopic. Measure before writing any markers so
 * nested spans cannot compound the correction.
 *
 * `roots` are the parts to look at, the whole body when omitted. Content the
 * engine has not laid out yet (a long section is laid out a part at a time)
 * is skipped: its styles are not computed until it is, and the engine's
 * `enter-layout` event hands it over before it is measured. Called for that
 * event and again after each stylesheet. */
export function normalizeReaderTextSizes(doc: Document, roots: readonly Element[] = doc.body ? [doc.body] : []): void {
  const win = doc.defaultView;
  if (!win || !doc.body) return;
  for (const root of roots) {
    root.removeAttribute("data-ra-small-text");
    for (const el of root.querySelectorAll("[data-ra-small-text]")) el.removeAttribute("data-ra-small-text");
  }
  const minimum = parseFloat(win.getComputedStyle(doc.body).fontSize) * 0.85;
  if (!Number.isFinite(minimum) || minimum <= 0) return;
  const parents = new Set<Element>();
  const filter = {
    acceptNode: (node: Node) =>
      node.nodeType === 1 && LayoutWindow.defers(node as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  };
  for (const root of roots) {
    if (LayoutWindow.defers(root)) continue;
    const walker = doc.createTreeWalker(
      root,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT | NodeFilter.SHOW_CDATA_SECTION,
      filter,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType !== 1 && node.textContent?.trim() && node.parentElement) parents.add(node.parentElement);
    }
  }
  const styles = new Map<Element, CSSStyleDeclaration>();
  const style = (el: Element) => {
    let value = styles.get(el);
    if (!value) {
      value = win.getComputedStyle(el);
      styles.set(el, value);
    }
    return value;
  };
  const small: Element[] = [];
  for (const el of parents) {
    if (el.closest(`${scriptOrGraphic}, script, style`) || parseFloat(style(el).fontSize) >= minimum - 0.01) continue;
    let script = false;
    for (let parent: Element | null = el; parent && parent !== doc.body; parent = parent.parentElement) {
      if (["super", "sub"].includes(style(parent).verticalAlign)) {
        script = true;
        break;
      }
    }
    if (!script) small.push(el);
  }
  for (const el of small) el.setAttribute("data-ra-small-text", "");
}
