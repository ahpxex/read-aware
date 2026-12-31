/**
 * The text of a section document as it is read: block by block, without what
 * is hidden or only annotates it. What walks a page's text by its sentences
 * (text-unit-index) or its paragraphs (page-passages) starts here.
 */
import { LayoutWindow } from "@foliate/paginator-window";
import { READER_BLOCK_TAGS } from "./reader-document-layout";

/**
 * Whether an element renders at all. Units must not cover text the reader
 * cannot see: the injected stylesheet hides EPUB 3 inline note bodies
 * (`<aside epub:type="footnote">`, see `reader-css.ts`), and a publisher may
 * hide anything else. A unit over hidden text would highlight nothing and
 * read the note aloud in the middle of a paragraph.
 */
function isRendered(el: Element): boolean {
  // A part of a long section that is not laid out yet is not hidden: it is on its way.
  if (LayoutWindow.defers(el)) return true;
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  if (!style) return true;
  return style.display !== "none" && style.visibility !== "hidden";
}

// A superscript that is only a reference mark, not reading text (note
// numbers, asterisks, daggers, bracketed numbers). Subscripts are never
// markers ("H₂O"); a superscript with letters stays ("1st", "Mᵐᵉ").
const REFERENCE_MARK = /^[\s\d\p{No}*†‡§¶[\]()（）【】〔〕.,]+$/u;

/**
 * Inline text that sits in the reading flow but is not part of the sentence:
 * note reference markers and ruby annotations. Handed to the segmenter, a
 * note number glued to a period ("…hello.¹ Then…") defeats the sentence
 * break (UAX #29 forbids a break between a terminator and a digit), fusing
 * two sentences into one unit; ruby text interleaves the gloss with the base
 * characters. Neither is read aloud by a human reader either.
 */
function isReadingAside(el: Element): boolean {
  const name = el.localName.toLowerCase();
  if (name === "rt" || name === "rp") return true;
  const epubType = el.getAttribute("epub:type") ?? el.getAttributeNS("http://www.idpf.org/2007/ops", "type");
  if (epubType?.split(/\s+/).includes("noteref") || el.getAttribute("role") === "doc-noteref") return true;
  return name === "sup" && REFERENCE_MARK.test(el.textContent ?? "");
}

/**
 * One stretch of a block's reading text: a text node, or a forced line break,
 * which reads as whitespace but has no text node to point a Range at.
 */
export type ReadingPiece = { node: Node; text: string } | { node: null; text: "\n" };

/** The text of one block element, without what its nested blocks hold. */
export type ReadingBlock = { element: Element; pieces: ReadingPiece[] };

/**
 * The readable text of a section, grouped per block, in reading order.
 *
 * One pass over the document. A block element opens a new group; text joins
 * the most recently opened block in document order, so trailing text after a
 * nested block stays with that block, as a Range from each block's start to
 * the next block's start would. Hidden subtrees contribute neither text nor
 * block boundaries; script/style and inline asides (note markers, ruby
 * annotations) keep their block boundaries but contribute no text. Text
 * before the first block is read only when the body has no blocks at all.
 *
 * A `<br>` is a line break in the text. It separates words as surely as a
 * space does, and nothing else may: the text layer of a PDF page is one span
 * per typeset line with a `<br>` between them and no trailing space, so
 * without it the last word of every line fuses with the first of the next
 * and a sentence that ends a line never ends ("…problem.The impact…").
 *
 * A per-block walk from each range's common ancestor would revisit every
 * preceding sibling (and restyle each element) for every block — quadratic in
 * a chapter's paragraph count, which stalled opening a long chapter in a
 * text-unit mode on phones.
 */
export function readingBlocks(doc: Document, blockTags: ReadonlySet<string> = READER_BLOCK_TAGS): ReadingBlock[] {
  const body = doc.body;
  if (!body) return [];
  const blocks: ReadingBlock[] = [];
  const leading: ReadingPiece[] = [];
  let current: ReadingPiece[] | null = null;
  const visit = (parent: Node, readable: boolean) => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
        if (readable && child.nodeValue) (current ?? leading).push({ node: child, text: child.nodeValue });
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      if (!isRendered(el)) continue;
      const name = el.tagName.toLowerCase();
      if (name === "br") {
        if (readable) (current ?? leading).push({ node: null, text: "\n" });
        continue;
      }
      if (blockTags.has(name)) {
        current = [];
        blocks.push({ element: el, pieces: current });
      }
      visit(el, readable && name !== "script" && name !== "style" && !isReadingAside(el));
    }
  };
  visit(body, true);
  return blocks.length ? blocks : [{ element: body, pieces: leading }];
}
