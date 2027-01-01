// READAWARE: keep publisher layout inside the text column.
//
// The paginator lays a section out in CSS columns (or one scrolled column). A
// few publisher idioms break out of that column and get clipped, or spill into
// the neighbouring page:
//
// - a body taken out of flow (`position: absolute`, `display: table`: a common
//   cover-page recipe), which leaves the columns empty — a blank page;
// - a body that lays its paragraphs out beside each other (`display: flex`);
// - a box of a fixed height whose text goes on below its edge, hidden or to be
//   scrolled to, and a box no column breaks (any but `overflow: visible`, an inline-block)
//   that is taller than the page: what does not fit is on no page;
// - a box beside a float that takes up the whole line (`overflow: auto` after a
//   floated picture): its text runs down the edge of the page, a letter wide;
// - padding wider than the page, or longer than it: lines a letter long, and
//   blank pages after them;
// - code set `white-space: pre` whose long lines never wrap;
// - text set `nowrap`, blocks with a fixed pixel width, and absolutely
//   positioned blocks sized against the multi-page viewport;
// - what is placed on "the page" (`position: absolute` with nothing around it
//   to be placed in) where that is all the pages side by side, or one
//   scrolled strip: it lands pages away, and by its size adds more of them;
// - tables wider than a column (scaled with `zoom`, or scrolled where the
//   engine would report the zoomed table's geometry unzoomed; one that is also
//   longer than the page, which a scroller would cut off, has its cells narrowed).
//
// "Wide" is along the lines of the text and "high" across them: in vertical
// writing the same things go wrong the other way around.
//
// Only elements that are measured to overflow are touched, and only through
// `data-foliate-fit` markers styled by one injected sheet, so each pass starts
// by removing the previous pass's markers: a new font size or column width is
// fitted from the publisher's own layout, never from an earlier fix.

import { setStylesImportant } from "./paginator-geometry.js";
import { LayoutWindow } from "./paginator-window.js";

const FIT = "data-foliate-fit";
const SHEET_ID = "foliate-fit";
/** A table narrower than this share of its width after scaling is scrolled instead of shrunk. */
const MIN_TABLE_SCALE = 0.6;
/** Rounding slack before an element counts as wider than the column. */
const SLACK_PX = 2;
/** Upper bound on elements measured per pass, so a pathological section cannot stall layout. */
const MAX_ELEMENTS = 20_000;

const SHEET = `
[${FIT}~="pre"] { white-space: pre-wrap !important; overflow-wrap: anywhere !important; }
[${FIT}~="text"] { white-space: normal !important; overflow-wrap: anywhere !important; }
[${FIT}~="flow"] { position: static !important; inset: auto !important; inline-size: auto !important; max-inline-size: 100% !important; }
[${FIT}~="clamp"] { max-inline-size: 100% !important; box-sizing: border-box !important; overflow-wrap: anywhere !important; }
[${FIT}~="whole"] { block-size: auto !important; max-block-size: none !important; overflow: visible !important; contain: none !important; }
[${FIT}~="open"] { padding-inline: 0 !important; margin-inline: 0 !important; }
[${FIT}~="short"] { padding-block: 0 !important; }
[${FIT}~="below"] { clear: both !important; }
[${FIT}~="root"] { display: flow-root !important; }
[${FIT}~="block"] { display: block !important; }
[${FIT}~="zoom"] { zoom: var(--foliate-fit-zoom) !important; }
[${FIT}~="scroll"] { display: block !important; max-inline-size: 100% !important; overflow: auto !important; }
[${FIT}~="squeeze"] { table-layout: fixed !important; inline-size: 100% !important; min-inline-size: 0 !important; }
[${FIT}~="tight"] :is(th, td) { padding-inline: 1px !important; }
[${FIT}~="squeeze"] :is(col, th, td) { inline-size: auto !important; min-inline-size: 0 !important; white-space: normal !important; overflow-wrap: anywhere !important; }
`;

/** Put an out-of-flow body back into the flow the columns are built from. */
export function flowBody(doc: Document): void {
  const style = doc.defaultView?.getComputedStyle(doc.body);
  if (!style) return;
  const styles: Record<string, string> = {};
  if (style.position === "absolute" || style.position === "fixed") styles.position = "static";
  if (style.display === "table" || style.display === "inline-table") styles.display = "block";
  // A page of its own that hides or scrolls what does not fit it: the columns are the pages here.
  if (style.overflowX !== "visible" || style.overflowY !== "visible") styles.overflow = "visible";
  // Sizes of a zoomed body do not add up to those of the page around it, and
  // the size of the text is the reader's to choose.
  for (const root of [doc.documentElement, doc.body])
    if (Number(doc.defaultView?.getComputedStyle(root).getPropertyValue("zoom") || 1) !== 1)
      setStylesImportant(root, { zoom: "1" });
  if (Object.keys(styles).length) setStylesImportant(doc.body, styles);
}

const px = (value: string) => parseFloat(value) || 0;

/** Measures along and across the lines of the text, whichever way it runs. */
type Axes = {
  inline: (rect: DOMRect) => number;
  block: (rect: DOMRect) => number;
  clientInline: (element: Element) => number;
  clientBlock: (element: Element) => number;
  scrollInline: (element: Element) => number;
  scrollBlock: (element: Element) => number;
  overflowBlock: (style: CSSStyleDeclaration) => string;
};
const HORIZONTAL: Axes = {
  inline: (rect) => rect.width,
  block: (rect) => rect.height,
  clientInline: (element) => element.clientWidth,
  clientBlock: (element) => element.clientHeight,
  scrollInline: (element) => element.scrollWidth,
  scrollBlock: (element) => element.scrollHeight,
  overflowBlock: (style) => style.overflowY,
};
const VERTICAL: Axes = {
  inline: (rect) => rect.height,
  block: (rect) => rect.width,
  clientInline: (element) => element.clientHeight,
  clientBlock: (element) => element.clientWidth,
  scrollInline: (element) => element.scrollHeight,
  scrollBlock: (element) => element.scrollWidth,
  overflowBlock: (style) => style.overflowX,
};

/** Whether the book hides, or keeps in a scroller, text of `element` that the box has no room for. */
function cutsText(element: Element, style: CSSStyleDeclaration, axes: Axes): boolean {
  if (axes.overflowBlock(style) === "visible") return false;
  const line = px(style.fontSize);
  const extent = axes.clientBlock(element);
  // Smaller than a letter, it is a way to hide something and meant so; over by
  // less than half a line, it cuts off nothing but the room under the last one.
  if (extent < line || axes.clientInline(element) < line) return false;
  return axes.scrollBlock(element) - extent > line / 2 && /\S/.test(element.textContent ?? "");
}

/**
 * Whether a body that lays its children out as boxes (flex, grid) can stay so:
 * a title page centres its lines like that. A chapter cannot. Its paragraphs
 * stand beside each other, a word wide, or run off the page together.
 */
function showsSideBySide(body: HTMLElement, axes: Axes, page: number): boolean {
  const lines = [...body.children].filter((child) => /\S/.test(child.textContent ?? "") && !LayoutWindow.defers(child));
  const [first, second] = lines.map((child) => child.getBoundingClientRect());
  const beside = first && second && (axes === VERTICAL ? second.right > first.left : second.top < first.bottom);
  return (
    !beside &&
    body.getClientRects().length <= 1 &&
    axes.scrollBlock(body) <= page + SLACK_PX &&
    axes.scrollInline(body) <= axes.clientInline(body) + SLACK_PX
  );
}

const holdsText = (element: Element) => /\S/.test(element.textContent ?? "");

/**
 * Whether this engine reports the geometry of a CSS-zoomed element zoomed.
 * Blink before Chrome 128 (the frozen system WebView of Android e-readers and
 * tablets without Google Play) draws a zoomed table at its zoomed size but
 * reports its client rects, and every range inside it, at the unzoomed size
 * and position: highlights, the selection menu and hit tests inside the table
 * land beside its text. WebKit and current Blink report zoomed geometry. The
 * engine is the same for every document, so it is measured once, and only
 * when a table would be zoomed.
 */
let zoomGeometry: boolean | undefined;
function zoomReportsGeometry(doc: Document): boolean {
  if (zoomGeometry !== undefined) return zoomGeometry;
  const probe = doc.createElement("div");
  probe.style.cssText = "position:absolute;visibility:hidden;left:0;top:0;width:100px;height:1px;zoom:0.5";
  doc.documentElement.append(probe);
  zoomGeometry = Math.abs(probe.getBoundingClientRect().width - 50) < 1;
  probe.remove();
  return zoomGeometry;
}

const hasMark = (element: Element, fit: string) => !!element.getAttribute(FIT)?.split(" ").includes(fit);

function mark(element: Element, fit: string) {
  const current = element.getAttribute(FIT);
  element.setAttribute(FIT, current ? `${current} ${fit}` : fit);
}

/** The elements a pass measures: the whole laid-out document, or the subtrees of `joined`. */
function* measured(body: HTMLElement, joined: readonly Element[] | undefined): Generator<Element, void, undefined> {
  if (joined) {
    for (const root of joined) {
      yield root;
      yield* root.querySelectorAll("*");
    }
    return;
  }
  // Content the layout window still defers has no boxes to measure; it is fitted when it joins.
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_ELEMENT, (node) =>
    LayoutWindow.defers(node as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  );
  for (let node = walker.nextNode(); node; node = walker.nextNode()) yield node as Element;
}

/** How an element is laid out, along and across its lines. */
type Box = {
  /** Its part on the first page it is on; the others make it broken. */
  first: DOMRect | undefined;
  broken: boolean;
  /** The widest of its parts. */
  width: number;
  /** Its own measures of itself and of what is in it. They leave out a zoom around it. */
  inline: number;
  block: number;
  contentInline: number;
  contentBlock: number;
};

/** An element a pass looks at. Its box is asked for by every step, and measured again only after one that wrote. */
class Item {
  readonly display: string;
  #box: Box | undefined;
  constructor(
    readonly element: Element,
    readonly style: CSSStyleDeclaration,
    readonly axes: Axes,
  ) {
    this.display = style.display;
  }
  get box(): Box {
    if (this.#box) return this.#box;
    const { element, axes, display } = this;
    const rects = element.getClientRects();
    let width = 0;
    // An element broken across columns has one rect per column.
    for (const rect of rects) width = Math.max(width, axes.inline(rect));
    const part = { first: rects[0], broken: rects.length > 1, width };
    // An inline box measures itself as nothing. Most of a book's elements are such.
    if (display === "inline") return (this.#box = { ...part, inline: 0, block: 0, contentInline: 0, contentBlock: 0 });
    return (this.#box = {
      ...part,
      inline: axes.clientInline(element),
      block: axes.clientBlock(element),
      contentInline: axes.scrollInline(element),
      contentBlock: axes.scrollBlock(element),
    });
  }
  forget() {
    this.#box = undefined;
  }
}

/** The document a pass works on, and what every step of it measures by. */
type Sheet = {
  doc: Document;
  win: Window & typeof globalThis;
  body: HTMLElement;
  axes: Axes;
  /** How much of the block direction a page holds; endless in scrolled flow. */
  page: number;
  elements: readonly Item[];
  /** The width of the column an element lies in. */
  roomOf: (element: Element) => number;
};

/** The width of one column inside `element`, when the book sets columns of its own there. */
function ownColumn(element: Element, style: CSSStyleDeclaration, axes: Axes): number | undefined {
  if (style.columnCount === "auto" && style.columnWidth === "auto") return;
  const room = axes.clientInline(element) - px(style.paddingInlineStart) - px(style.paddingInlineEnd);
  if (room <= 0) return;
  const gap = style.columnGap === "normal" ? px(style.fontSize) : px(style.columnGap);
  const most = style.columnCount === "auto" ? Infinity : Number(style.columnCount);
  const fitting = style.columnWidth === "auto" ? Infinity : Math.floor((room + gap) / (px(style.columnWidth) + gap));
  return (room + gap) / Math.max(1, Math.min(most, fitting)) - gap;
}

/** The column each element lies in: the body's, unless a box around it sets narrower ones. */
function columns(body: HTMLElement, axes: Axes): (element: Element) => number {
  const win = body.ownerDocument.defaultView!;
  const rooms = new Map<Element, number>([[body.parentElement!, axes.clientInline(body)]]);
  const within = (around: Element): number => {
    const known = rooms.get(around);
    if (known !== undefined) return known;
    const style = win.getComputedStyle(around);
    const inherited =
      around === body
        ? axes.clientInline(body) - px(style.paddingInlineStart) - px(style.paddingInlineEnd)
        : within(around.parentElement!);
    const room = Math.min(inherited, ownColumn(around, style, axes) ?? Infinity);
    rooms.set(around, room);
    return room;
  };
  return (element) => within(element.parentElement!);
}

// Each step says whether it wrote anything.

/** Put what was placed on "the page" back into the flow, where there is no such page. */
function returnStrays({ doc, win, body, axes, page, elements }: Omit<Sheet, "roomOf">): boolean {
  const vertical = axes === VERTICAL;
  const root = doc.documentElement;
  // One page with the frame around it alone is the page a title or a cover
  // was made for. Over several, nothing can be told its place on "the page".
  const onePage =
    page !== Infinity &&
    body.getClientRects().length <= 1 &&
    (vertical ? win.innerHeight - root.offsetHeight : win.innerWidth - root.offsetWidth) <= 1;
  /** Whether `element` is placed in the page itself: in nothing of the book's. */
  const placedOnPage = (element: Element): boolean => {
    for (let around = element.parentElement; around && around !== root; around = around.parentElement) {
      const { position, transform } = win.getComputedStyle(around);
      if (position !== "static" || transform !== "none") return false;
    }
    return true;
  };
  /** Whether text of `element` runs past the far edges of the one page: it stands on no other. */
  const leavesPage = (element: Element): boolean => {
    if (!holdsText(element)) return false;
    const range = doc.createRange();
    range.selectNodeContents(element);
    const { right, bottom } = range.getBoundingClientRect();
    return right > win.innerWidth + SLACK_PX || bottom > win.innerHeight + SLACK_PX;
  };
  const strays = (element: Element): boolean => {
    const box = element.getBoundingClientRect();
    // Hidden where no page reaches, or too small to see: meant for no reader's eyes.
    if (box.width < 2 || box.height < 2 || box.right <= 0 || box.bottom <= 0) return false;
    if (!placedOnPage(element)) return false;
    if (onePage) return leavesPage(element);
    if (page !== Infinity) return true;
    // In a strip, a page number in the margin stands beside its own paragraph.
    // What does not is at the foot or the head of a page the strip has none of.
    const beside = element.parentElement!;
    if (beside === body) return true;
    const line = beside.getBoundingClientRect();
    // Nothing else is in there to stand beside.
    if (!line.width || !line.height) return true;
    return vertical
      ? box.right <= line.left || box.left >= line.right
      : box.bottom <= line.top || box.top >= line.bottom;
  };
  let placed = elements.filter(({ style }) => style.position === "absolute" || style.position === "fixed");
  let wrote = false;
  while (placed.length) {
    const stray = placed.filter(({ element }) => strays(element));
    if (!stray.length) break;
    wrote = true;
    for (const { element } of stray) mark(element, "flow");
    // What was placed in one of these is now placed on the page itself.
    placed = placed.filter((each) => !stray.includes(each));
  }
  return wrote;
}

/** In the flow, and not itself a float: what floats before it can stand in its way. */
const inFlow = (style: CSSStyleDeclaration) =>
  style.float === "none" && (style.position === "static" || style.position === "relative");
const STACKED = /^(?:block|flow-root|flex|grid)$/;

/** Give text room that white around it, or a float beside it, leaves without any; and take away white longer than a page. */
function makeRoom({ axes, page, elements, roomOf }: Sheet): boolean {
  const fits: { element: Element; fit: "open" | "short" | "below" }[] = [];
  /** Boxes beside a float that takes up the line. What is in them has room again when they have. */
  const pressed: Element[] = [];
  for (const { element, style, display, box } of elements) {
    if (display === "inline" || display === "none" || !box.first) continue;
    // Most have none, and every value asked for costs on a long chapter.
    const padded = style.padding !== "0px";
    if (padded && Math.max(px(style.paddingBlockStart), px(style.paddingBlockEnd)) > page)
      fits.push({ element, fit: "short" });
    const padding = padded ? px(style.paddingInlineStart) + px(style.paddingInlineEnd) : 0;
    const room = roomOf(element);
    const least = Math.min(box.width - padding, axes.inline(box.first));
    if (least >= room / 4) continue;
    const letter = px(style.fontSize);
    if (least >= letter * 2 || room <= letter * 8 || !holdsText(element)) continue;
    const white = padding + px(style.marginInlineStart) + px(style.marginInlineEnd);
    if (white > room / 2 && box.width - padding < letter * 2) fits.push({ element, fit: "open" });
    else if (inFlow(style) && STACKED.test(display) && axes.inline(box.first) < letter * 2) {
      if (pressed.some((outer) => outer.contains(element))) continue;
      pressed.push(element);
      fits.push({ element, fit: "below" });
    }
  }
  for (const { element, fit } of fits) mark(element, fit);
  return fits.length > 0;
}

/** Bring what is wider than its column into it. */
function fitWidths({ doc, win, axes, page, elements, roomOf }: Sheet): boolean {
  const wide: { element: Element; width: number; limit: number }[] = [];
  /** Blocks whose text runs out of them in one line. */
  const long: Element[] = [];
  for (const { element, box } of elements) {
    const limit = roomOf(element);
    if (box.width > limit + SLACK_PX) wide.push({ element, width: box.width, limit });
    else if (box.contentInline > limit + SLACK_PX) long.push(element);
  }
  const within = (inner: Element, outer: Element) => inner !== outer && outer.contains(inner);
  // Tables scale or scroll as a whole; a wrapper around one is clamped as well.
  const tables = wide.filter(
    ({ element }) =>
      element.localName === "table" &&
      !wide.some((other) => other.element.localName === "table" && within(element, other.element)),
  );
  // Probed (once per session) between the measurements and the first write.
  const zoomable = tables.some(({ width, limit }) => limit / width >= MIN_TABLE_SCALE) && zoomReportsGeometry(doc);
  // Where zoom would misplace everything measured inside the table, it scrolls.
  const zooms = ({ width, limit }: { width: number; limit: number }) => zoomable && limit / width >= MIN_TABLE_SCALE;
  const unwrapped = (element: Element) => {
    const { whiteSpace } = win.getComputedStyle(element);
    return whiteSpace === "pre" ? "pre" : whiteSpace === "nowrap" ? "text" : null;
  };
  /** Text that one line of makes as wide as it is. */
  const unbroken = [...long, ...wide.map(({ element }) => element)].filter((element) => unwrapped(element) !== null);
  // Longer than the page, a scroller would cut the table off; wide for want of
  // line breaks, it has no columns to keep apart. Its cells share the width.
  const narrowed = new Set(
    tables.filter(
      (table) =>
        !zooms(table) &&
        (axes.clientBlock(table.element) > page || unbroken.some((line) => table.element.contains(line))),
    ),
  );
  const others = wide.filter(
    ({ element }) =>
      element.localName !== "table" &&
      !tables.some((table) => within(element, table.element)) &&
      !wide.some((other) => other.element.localName !== "table" && within(element, other.element)),
  );
  const inTable = (element: Element) =>
    tables.some((table) => table.element === element || within(element, table.element));
  const narrowedAround = (element: Element) => [...narrowed].some((table) => table.element.contains(element));
  const lines = new Set(unbroken.filter((element) => !inTable(element) || narrowedAround(element)));
  // Unbreakable text inside what is too wide: code lines and nowrap runs.
  for (const { element } of others)
    for (const inner of [element, ...element.querySelectorAll("*")]) if (!inTable(inner)) lines.add(inner);
  const lineFits = [...lines].map((element) => ({ element, fit: unwrapped(element) }));
  const otherFits = others.map(({ element }) => {
    // Positioned out of flow, it sizes against the whole multi-page viewport
    // (a title page's publisher line, say); put it back in the column.
    const { position } = win.getComputedStyle(element);
    return { element, fit: position === "absolute" || position === "fixed" ? "flow" : "clamp" };
  });

  for (const table of tables) {
    const { element, width, limit } = table;
    if (zooms(table)) {
      mark(element, "zoom");
      (element as HTMLElement).style.setProperty("--foliate-fit-zoom", (limit / width).toFixed(3));
    } else if (narrowed.has(table)) {
      const cells = Math.max(1, ...[...(element as HTMLTableElement).rows].map((row) => row.cells.length));
      mark(element, limit / cells < px(win.getComputedStyle(element).fontSize) * 3 ? "squeeze tight" : "squeeze");
    } else mark(element, "scroll");
  }
  for (const { element, fit } of [...otherFits, ...lineFits]) if (fit) mark(element, fit);
  return tables.length > 0 || otherFits.length > 0 || lineFits.some(({ fit }) => fit);
}

/** Lay out on the following pages what a box keeps below its own edge, or the page's. */
function uncut({ axes, page, elements, roomOf }: Sheet): void {
  const fits: { element: Element; fit: "whole" | "root" | "block" | "below" }[] = [];
  for (const { element, style, display, box } of elements) {
    const { first } = box;
    if (!first) continue;
    // Columns of a box that may grow no longer go on beside it.
    if (box.contentInline > box.inline + SLACK_PX && ownColumn(element, style, axes) !== undefined) {
      fits.push({ element, fit: "whole" });
      continue;
    }
    const inline = display.startsWith("inline-");
    const extent = Math.max(box.block, box.broken ? 0 : axes.block(first));
    const inOnePiece =
      !box.broken && extent + (inline ? px(style.marginBlockStart) + px(style.marginBlockEnd) : 0) > page;
    // A table that scrolls along its lines was just made to.
    if (!box.block || (!inOnePiece && box.contentBlock <= extent) || hasMark(element, "scroll")) continue;
    if (cutsText(element, style, axes) || (inOnePiece && axes.overflowBlock(style) !== "visible")) {
      fits.push({ element, fit: "whole" });
      if (inline) fits.push({ element, fit: "block" });
      if (display !== "block") continue;
      // Most often the box hides nothing and only closes around its floats: it still does.
      fits.push({ element, fit: "root" });
      // In one piece it stood below what floats before it. Over the pages it
      // may begin beside that, in no width at all.
      if (inFlow(style) && axes.inline(first) > roomOf(element) * 0.9) fits.push({ element, fit: "below" });
    } else if (inOnePiece && inline) fits.push({ element, fit: "block" });
  }
  for (const { element, fit } of fits) mark(element, fit);
}

/**
 * Fit every element wider than the column it lies in, and every box that
 * keeps part of its text off the page.
 *
 * A pass over the document starts from the publisher's layout: the previous
 * pass's markers are removed first. `joined` names content that has just
 * joined the layout (see `LayoutWindow`): only it is measured, and what the
 * rest of the document already carries is kept. Each step measures everything
 * before it writes anything, so a document that needs no step is laid out once.
 */
export function fitWideContent(doc: Document, joined?: readonly Element[]): void {
  const win = doc.defaultView;
  const body = doc.body;
  if (!win || !body) return;
  if (!doc.getElementById(SHEET_ID)) {
    const sheet = doc.createElement("style");
    sheet.id = SHEET_ID;
    sheet.textContent = SHEET;
    (doc.head ?? doc.documentElement).append(sheet);
  }
  if (!joined)
    for (const element of doc.querySelectorAll(`[${FIT}]`)) {
      element.removeAttribute(FIT);
      (element as HTMLElement).style?.removeProperty("--foliate-fit-zoom");
    }
  const bodyStyle = win.getComputedStyle(body);
  const vertical = bodyStyle.writingMode.startsWith("vertical");
  const axes = vertical ? VERTICAL : HORIZONTAL;
  const rootStyle = win.getComputedStyle(doc.documentElement);
  const page = rootStyle.columnWidth === "auto" ? Infinity : px(vertical ? rootStyle.width : rootStyle.height);
  if (/flex|grid/.test(bodyStyle.display) && !showsSideBySide(body, axes, page)) mark(body, "block");

  const elements: Item[] = [];
  let seen = 0;
  for (const element of measured(body, joined)) {
    if (++seen > MAX_ELEMENTS) break;
    // Media are sized by the paginator itself; formulas and vector art keep their geometry.
    if (!element.closest("img, svg, video, canvas, math"))
      elements.push(new Item(element, win.getComputedStyle(element), axes));
  }
  const sheet = { doc, win, body, axes, page, elements };
  let roomOf = columns(body, axes);
  /** After a step: what it wrote changes what the next one measures. */
  const remeasure = (wrote: boolean) => {
    if (!wrote) return;
    for (const item of elements) item.forget();
    roomOf = columns(body, axes);
  };
  remeasure(returnStrays(sheet));
  remeasure(makeRoom({ ...sheet, roomOf }));
  // No room at all is a page on its way from one layout to another.
  if (body.firstElementChild && roomOf(body.firstElementChild) <= 0) return;
  remeasure(fitWidths({ ...sheet, roomOf }));
  uncut({ ...sheet, roomOf });
}
