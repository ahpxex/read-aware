/**
 * Words set small above other words, drawn over the page: nothing is put into
 * the text, so lines break where they did.
 */
import { rangeContentRects } from "@foliate/range-rects";

const SVG = "http://www.w3.org/2000/svg";
/** Against the size of the words below, and never smaller than the app's smallest type. */
const SIZE = 0.62;
const LEAST_PX = 11;
/** The most room one takes, in its own size: past this it is cut short. */
const MOST_EM = 11;

export type PlacedWord = { range: Range; text: string; language?: string };

type Box = { word: PlacedWord; center: number; across: number; size: number };

let ruler: CanvasRenderingContext2D | null | undefined;
function widthOf(text: string, font: string): number {
  ruler ??= document.createElement("canvas").getContext("2d");
  if (!ruler) return text.length;
  ruler.font = font;
  return ruler.measureText(text).width;
}

function fitted(text: string, room: number, font: string): string {
  if (widthOf(text, font) <= room) return text;
  // Not between the halves of one character.
  let end = text.length;
  while (end > 1) {
    end -= /[\uDC00-\uDFFF]/.test(text[end - 1]!) ? 2 : 1;
    const cut = `${text.slice(0, end).trimEnd()}…`;
    if (end > 0 && widthOf(cut, font) <= room) return cut;
  }
  return "";
}

/** Draws `words` above where they stand now; called again whenever the page is laid out. */
export function drawWordsAbove(doc: Document, words: readonly PlacedWord[]): SVGElement {
  const group = document.createElementNS(SVG, "g");
  const style = doc.defaultView?.getComputedStyle(doc.body);
  const vertical = style?.writingMode.startsWith("vertical") ?? false;
  const family = getComputedStyle(document.body).fontFamily || "sans-serif";
  group.setAttribute("fill", style?.color ?? "currentColor");
  group.setAttribute("text-anchor", "middle");
  group.style.fontFamily = family;
  group.style.opacity = "0.72";
  if (vertical) group.style.writingMode = "vertical-rl";

  const lines = new Map<number, Box[]>();
  for (const word of words) {
    const rect = Array.from(rangeContentRects(word.range)).find(({ width, height }) => width > 0 && height > 0);
    const element = word.range.startContainer.parentElement;
    if (!rect || !element) continue;
    const below = Number.parseFloat(doc.defaultView?.getComputedStyle(element).fontSize ?? "") || 0;
    const size = Math.max(LEAST_PX, below * SIZE);
    const box: Box = vertical
      ? { word, center: rect.top + rect.height / 2, across: rect.right + size * 0.55, size }
      : { word, center: rect.left + rect.width / 2, across: rect.top - size * 0.12, size };
    // Words of one line stand within a pixel of each other across it, but a page apart on another.
    const line = Math.round(box.across / 4);
    const boxes = lines.get(line) ?? lines.get(line - 1) ?? lines.get(line + 1);
    if (boxes) boxes.push(box);
    else lines.set(line, [box]);
  }
  for (const boxes of lines.values()) {
    boxes.sort((a, b) => a.center - b.center);
    boxes.forEach((box, index) => {
      const font = `${box.size}px ${family}`;
      const before = boxes[index - 1];
      const after = boxes[index + 1];
      // Each has the room up to halfway to its neighbours, so no two ever meet.
      const half = Math.min(
        before ? (box.center - before.center) / 2 : Number.POSITIVE_INFINITY,
        after ? (after.center - box.center) / 2 : Number.POSITIVE_INFINITY,
        (MOST_EM * box.size) / 2,
      );
      const text = fitted(box.word.text, 2 * half - box.size * 0.4, font);
      if (!text) return;
      const node = document.createElementNS(SVG, "text");
      node.textContent = text;
      node.style.fontSize = `${box.size}px`;
      if (box.word.language) node.setAttribute("lang", box.word.language);
      node.setAttribute("x", String(vertical ? box.across : box.center));
      node.setAttribute("y", String(vertical ? box.center : box.across));
      group.append(node);
    });
  }
  return group;
}
