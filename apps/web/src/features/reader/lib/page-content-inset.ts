/**
 * One note on the page: an inset beside, under or in the margin of its
 * passage. The place is styled by the reader's stylesheet (`pageContentCss`);
 * what is in it is written here, as text.
 */
import { createInset } from "@foliate/insets";
import type { PluginPageNote, PluginPagePlacement } from "@/features/plugins";
import { inferBookLanguage, isAlphabeticLanguage, isAlphabeticText, normalizeBookLanguage } from "./book-language";
import type { Passage } from "./page-passages";

export type InsetPlace = Exclude<PluginPagePlacement, "above">;
export type InsetShows =
  | { state: "note"; note: PluginPageNote }
  | { state: "pending" }
  | { state: "failed"; message: string; retry: string | null };

const NOTED = "data-ra-noted";
const PLACE = "data-ra-place";
/** On the button that asks again, for the tap that lands on it. */
const RETRY = "data-ra-retry";

/** The child of `ancestor` that holds `node`. */
function childHolding(ancestor: Element, node: Node): ChildNode {
  let at: Node = node;
  while (at.parentNode && at.parentNode !== ancestor) at = at.parentNode;
  return at as ChildNode;
}

const SCALE: Record<InsetPlace, string> = { below: "0.92em", beside: "1em", margin: "0.78em" };

function write(root: ShadowRoot, passage: Passage, place: InsetPlace, shows: InsetShows): void {
  const doc = passage.element.ownerDocument;
  const make = <K extends keyof HTMLElementTagNameMap>(name: K, text?: string) => {
    // A book's document can be XHTML or HTML; these are HTML elements in both.
    const element = doc.createElementNS("http://www.w3.org/1999/xhtml", name) as HTMLElementTagNameMap[K];
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const body = make("div");
  // Headings' translations keep the heading's own size: they are read as one with it.
  const size = passage.kind === "heading" && place !== "margin" ? "0.86em" : SCALE[place];
  body.style.cssText = `font-size: ${size}; line-height: ${place === "margin" ? "1.5" : "inherit"}; opacity: ${
    shows.state === "note" ? "0.78" : "0.55"
  }; overflow-wrap: anywhere`;
  if (shows.state === "note") {
    const { note } = shows;
    if (note.language) body.lang = note.language;
    body.dir = "auto";
    if (note.kind === "text")
      for (const [index, line] of note.text.split(/\n+/).entries()) {
        const paragraph = make("div", line);
        if (index) paragraph.style.marginBlockStart = "0.4em";
        body.append(paragraph);
      }
    else
      for (const word of note.words) {
        const line = make("div", `${passage.text.slice(word.start, word.end)} — ${word.text}`);
        body.append(line);
      }
  } else if (shows.state === "pending") {
    body.textContent = "…";
    body.setAttribute("aria-hidden", "true");
  } else {
    body.append(make("span", shows.message));
    if (shows.retry) {
      const retry = make("button", shows.retry);
      retry.type = "button";
      retry.setAttribute(RETRY, "");
      retry.style.cssText =
        "all: unset; cursor: pointer; margin-inline-start: 0.6em; text-decoration: underline; text-underline-offset: 0.2em";
      body.append(retry);
    }
  }
  root.replaceChildren(body);
}

/**
 * How far a block's text stands in from the column at both ends of its lines,
 * in the block's own em: a book sets its indents in those, so they keep when
 * the reader changes the size.
 */
function indentOf(block: Element): { start: number; end: number } {
  const view = block.ownerDocument.defaultView;
  const { body } = block.ownerDocument;
  let start = 0;
  let end = 0;
  if (!view) return { start, end };
  const px = (value: string) => Number.parseFloat(value) || 0;
  for (let at: Element | null = block; at && at !== body; at = at.parentElement) {
    const style = view.getComputedStyle(at);
    start += px(style.marginInlineStart) + px(style.borderInlineStartWidth) + px(style.paddingInlineStart);
    end += px(style.marginInlineEnd) + px(style.borderInlineEndWidth) + px(style.paddingInlineEnd);
  }
  const size = px(view.getComputedStyle(block).fontSize) || 16;
  return { start: start / size, end: end / size };
}

/** What a note is written in, which is seldom what the book around it is: the stylesheet sets each its own way. */
function markScript(element: HTMLElement, { note }: Extract<InsetShows, { state: "note" }>): void {
  const text = note.kind === "text" ? note.text : note.words.map((word) => word.text).join(" ");
  const language = normalizeBookLanguage(note.language) ?? inferBookLanguage(text);
  const alphabetic = note.language ? isAlphabeticLanguage(note.language) : isAlphabeticText(text);
  element.toggleAttribute("data-ra-alphabetic", alphabetic ?? true);
  element.toggleAttribute("data-ra-han", language === "zh");
}

export type PlacedInset = { element: HTMLElement; remove(): void };

/** Sets a note into the document. The caller has the page laid out again. */
export function placeInset(passage: Passage, place: InsetPlace, shows: InsetShows): PlacedInset {
  const { element: block, first, last } = passage;
  const { element, root } = createInset(block.ownerDocument);
  element.setAttribute(PLACE, place);
  write(root, passage, place, shows);
  if (shows.state === "note") markScript(element, shows);
  if (place === "below") {
    // After its own text and before a list or paragraph nested in the block.
    let after = childHolding(block, last);
    const next = after.nextSibling;
    if (next?.nodeType === 1 && (next as Element).localName === "br") after = next;
    // Another content's note on the same passage comes first.
    while (after.nextSibling && (after.nextSibling as Element).localName === element.localName)
      after = after.nextSibling;
    after.after(element);
  } else {
    const { start, end } = indentOf(block);
    element.style.setProperty("--ra-indent-start", `${start}em`);
    element.style.setProperty("--ra-indent-end", `${end}em`);
    childHolding(block, first).before(element);
    block.setAttribute(NOTED, "");
  }
  return {
    element,
    remove() {
      element.remove();
      if (!block.querySelector(`:scope > [${PLACE}="beside"], :scope > [${PLACE}="margin"]`))
        block.removeAttribute(NOTED);
    },
  };
}

/** Whether a tap in the book landed on a note's own button. */
export const isInsetRetry = (event: Event): boolean =>
  event.composedPath().some((target) => (target as Partial<Element>).hasAttribute?.(RETRY) === true);
