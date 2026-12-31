/**
 * The paragraphs of a section document, as a plugin is given them for page
 * content, and where each one stands so that its note can be set beside it.
 */
import type { PluginPagePassage } from "@/features/plugins";
import { readingBlocks, type ReadingPiece } from "./reading-blocks";
import { READER_BLOCK_TAGS } from "./reader-document-layout";

/** A table's cells are read one by one, and each has room for its own note. */
const PASSAGE_TAGS: ReadonlySet<string> = new Set([...READER_BLOCK_TAGS, "td", "th"].filter((name) => name !== "tr"));
/** Text that is not prose, or that a note would come between. */
const NOT_PASSAGES = "pre, math, nav, form, audio, caption, svg";
/** A chapter set as one block with line breaks is cut at them, once a stretch is this long. */
const LONG_BLOCK = 1_200;
const STRETCH = 300;

export type PassageText = Omit<PluginPagePassage, "id">;

export type Passage = PassageText & {
  element: Element;
  pieces: ReadingPiece[];
  /** Its first and last text inside `element`. */
  first: Node;
  last: Node;
};

/** The pieces' text with every run of white space as one space, which is how the page shows it. */
const joined = (pieces: readonly ReadingPiece[]) =>
  pieces
    .map((piece) => piece.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();

function kindOf(element: Element): PassageText["kind"] {
  const name = element.localName.toLowerCase();
  if (/^h[1-6]$/.test(name)) return "heading";
  if (name === "li" || name === "dt" || name === "dd") return "item";
  if (name === "td" || name === "th") return "cell";
  return "paragraph";
}

function languageOf(element: Element): string | undefined {
  for (let at: Element | null = element; at; at = at.parentElement) {
    const declared = at.getAttribute("lang") || at.getAttributeNS("http://www.w3.org/XML/1998/namespace", "lang");
    if (declared) return declared;
  }
  return undefined;
}

function stretches(pieces: ReadingPiece[]): ReadingPiece[][] {
  const length = pieces.reduce((sum, piece) => sum + piece.text.length, 0);
  if (length <= LONG_BLOCK) return [pieces];
  const cut: ReadingPiece[][] = [[]];
  let size = 0;
  for (const piece of pieces) {
    cut[cut.length - 1]!.push(piece);
    size += piece.text.length;
    if (piece.node || size < STRETCH) continue;
    cut.push([]);
    size = 0;
  }
  return cut;
}

export function pagePassages(doc: Document): Passage[] {
  const passages: Passage[] = [];
  for (const { element, pieces } of readingBlocks(doc, PASSAGE_TAGS)) {
    if (!pieces.length || element.closest(NOT_PASSAGES)) continue;
    const kind = kindOf(element);
    const language = languageOf(element);
    for (const stretch of stretches(pieces)) {
      const text = joined(stretch);
      if (!/\p{L}/u.test(text)) continue;
      const own = stretch.flatMap(({ node }) => (node && element.contains(node) ? [node] : []));
      const first = own[0];
      const last = own[own.length - 1];
      if (first && last)
        passages.push({ text, kind, ...(language ? { language } : {}), element, pieces: stretch, first, last });
    }
  }
  return passages;
}

/** The words `start`–`end` of a passage's text as they stand on the page; null when they are gone. */
export function passageRange(passage: Passage, start: number, end: number): Range | null {
  let at = 0;
  let space = false;
  let from: [Node, number] | null = null;
  let to: [Node, number] | null = null;
  for (const { node, text } of passage.pieces) {
    for (let offset = 0; offset < text.length; offset += 1) {
      if (/\s/.test(text[offset]!)) {
        space = at > 0;
        continue;
      }
      if (space) at += 1;
      space = false;
      if (node && at >= start && at < end) {
        from ??= [node, offset];
        to = [node, offset + 1];
      }
      at += 1;
      if (at >= end) break;
    }
    if (at >= end) break;
  }
  const doc = passage.element.ownerDocument;
  if (!from || !to || !doc.contains(from[0]) || !doc.contains(to[0])) return null;
  const range = doc.createRange();
  range.setStart(...from);
  range.setEnd(...to);
  return range;
}
