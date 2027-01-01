import type { Anchor } from "./book.js";
import { INSET, isInset } from "./insets.js";
import { LayoutWindow } from "./paginator-window.js";

export type RectMapper = (rect: DOMRect) => { left: number; right: number };

const isElement = (node: Node): node is Element => node.nodeType === 1;

// collapsed range doesn't return client rects sometimes (or always?)
// try make get a non-collapsed range or element
export const uncollapse = (range: Element | Range): Element | Range | null => {
  if (!("collapsed" in range) || !range.collapsed) return range;
  const { endOffset, endContainer } = range;
  if (isElement(endContainer)) {
    const node = endContainer.childNodes[endOffset];
    if (node && isElement(node)) return node;
    return endContainer;
  }
  if (endOffset + 1 < (endContainer.textContent?.length ?? 0)) range.setEnd(endContainer, endOffset + 1);
  else if (endOffset > 1) range.setStart(endContainer, endOffset - 1);
  else return endContainer.parentElement;
  return range;
};

const hasSize = ({ width, height }: DOMRect) => width > 0 && height > 0;

/**
 * READAWARE: which box of a range is the place it stands for. A long inset
 * (see insets.ts) can fill whole pages, and a page of it is named by the range
 * around it: its first box would be the page the inset begins on.
 */
const insetFragments = new WeakMap<Element | Range, number>();

/**
 * READAWARE: an anchor without the insets it starts with. One set at the head
 * of a paragraph may stand pages after it, in a margin still full of others.
 */
const pastInsets = (anchor: Element | Range): Element | Range => {
  if (!("startContainer" in anchor) || !isElement(anchor.startContainer)) return anchor;
  const { childNodes } = anchor.startContainer;
  let offset = anchor.startOffset;
  while (childNodes[offset] && isInset(childNodes[offset]!)) offset += 1;
  if (offset === anchor.startOffset) return anchor;
  const range = anchor.cloneRange();
  range.setStart(anchor.startContainer, offset);
  return range;
};

/**
 * READAWARE: where an anchor lies, or null when nothing of it is laid out.
 *
 * A range has rects for its text and for the elements wholly inside it. The
 * range of a page that shows nothing but one picture has neither: it runs from
 * the start of the picture's block to the picture itself. Its place is then
 * that of the elements it runs between, the inner one first, for an outer one
 * may begin pages before it.
 */
export const anchorRect = (anchor: Element | Range): DOMRect | null => {
  const fragment = insetFragments.get(anchor);
  const target = uncollapse(fragment === undefined ? pastInsets(anchor) : anchor);
  // When the start of the range is immediately after a hyphen in the previous
  // column, there is an extra zero width rect in that column.
  const rects = target ? Array.from(target.getClientRects()) : [];
  const sized =
    fragment === undefined
      ? rects.find(hasSize)
      : rects
          .filter(hasSize)
          .slice(0, fragment + 1)
          .at(-1);
  if (sized) return sized;
  if ("startContainer" in anchor) {
    const elementOf = (node: Node) => (isElement(node) ? node : node.parentElement);
    const start = elementOf(anchor.startContainer);
    const end = elementOf(anchor.endContainer);
    for (const element of end && start?.contains(end) ? [end, start] : [start, end]) {
      const rect = element && Array.from(element.getClientRects()).find(hasSize);
      if (rect) return rect;
    }
  }
  return rects[0] ?? null;
};

const makeRange = (doc: Document, node: Node, start: number, end = start): Range => {
  const range = doc.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  return range;
};

const firstMatchingOffset = (length: number, matches: (offset: number) => boolean): number => {
  let start = 0,
    end = length;
  while (start < end) {
    const mid = Math.floor(start + (end - start) / 2);
    if (matches(mid)) end = mid;
    else start = mid + 1;
  }
  return start;
};

const { FILTER_ACCEPT, FILTER_REJECT, FILTER_SKIP } = NodeFilter;

// needed cause there seems to be a bug in `getBoundingClientRect()` in Firefox
// where it fails to include rects that have zero width and non-zero height
// (CSSOM spec says "rectangles [...] of which the height or width is not zero")
// which makes the visible range include an extra space at column boundaries
const getBoundingClientRect = (target: Range | Element): DOMRect => {
  let top = Infinity,
    right = -Infinity,
    left = Infinity,
    bottom = -Infinity;
  for (const rect of target.getClientRects()) {
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  return new DOMRect(left, top, right - left, bottom - top);
};

/** The rect of what is laid out, or null when nothing is: an all-zero rect is then no place at all. */
const boxOf = (target: Element | Range): DOMRect | null => {
  const rect = target.getBoundingClientRect();
  if (rect.width || rect.height || rect.x || rect.y) return rect;
  return target.getClientRects().length ? rect : null;
};

/**
 * READAWARE: children a container must have before they are searched rather
 * than walked. A page turn asks for the visible range of a body that can hold
 * thousands of blocks; measuring each of them was most of the turn's script.
 */
const SEARCHED_CHILDREN = 32;

/**
 * READAWARE: the insets in view, for a page that shows nothing of the book's
 * own text: the range around them, or null. Which of its boxes the page shows
 * is remembered with the range (see `insetFragments`).
 */
const visibleInsets = (doc: Document, start: number, end: number, mapRect: RectMapper): Range | null => {
  let first: Element | undefined, last: Element | undefined;
  let fragment = 0;
  for (const inset of doc.body.querySelectorAll(INSET)) {
    const boxes = Array.from(inset.getClientRects()).filter(hasSize).map(mapRect);
    const at = boxes.findIndex(({ left, right }) => right > start && left < end);
    if (at < 0) {
      if (first) break;
      continue;
    }
    if (!first) {
      first = inset;
      fragment = at;
    }
    last = inset;
  }
  if (!first || !last) return null;
  const range = doc.createRange();
  range.setStartBefore(first);
  range.setEndAfter(last);
  insetFragments.set(range, fragment);
  return range;
};

export const getVisibleRange = (doc: Document, start: number, end: number, mapRect: RectMapper): Range => {
  // Which nodes are visible: what a walk in document order accepts. An element
  // must be wholly in view (offsets cannot point inside it), a text node only partly.
  const acceptNode = (node: Node): number => {
    const name = isElement(node) ? node.localName.toLowerCase() : null;
    // ignore all scripts, styles, and their children
    if (name === "script" || name === "style") return FILTER_REJECT;
    if (isElement(node)) {
      // Not laid out yet: no box, so nothing of it can be on screen.
      // An inset is on the page and not in the book: no position is taken in it.
      if (LayoutWindow.defers(node) || isInset(node)) return FILTER_REJECT;
      const rect = boxOf(node);
      // READAWARE: no box of its own (display: none, or contents): what
      // shows of it is its children's. An all-zero rect is not a place, and
      // read as one it pulled a hidden element far down the chapter onto the
      // first page.
      if (!rect) return FILTER_SKIP;
      const { left, right } = mapRect(rect);
      // no need to check child nodes if it's completely out of view
      if (right < start || left > end) return FILTER_REJECT;
      // elements must be completely in view to be considered visible
      // because you can't specify offsets for elements
      if (left >= start && right <= end) return FILTER_ACCEPT;
      // TODO: it should probably allow elements that do not contain text
      // because they can exceed the whole viewport in both directions
      // especially in scrolled mode
    } else {
      // ignore empty text nodes
      if (!node.nodeValue?.trim()) return FILTER_SKIP;
      // create range to get rect
      const range = doc.createRange();
      range.selectNodeContents(node);
      const rect = boxOf(range);
      if (!rect) return FILTER_SKIP;
      const { left, right } = mapRect(rect);
      // it's visible if any part of it is in view
      if (right >= start && left <= end) return FILTER_ACCEPT;
    }
    return FILTER_SKIP;
  };
  const shown = (node: Node) => node.nodeType === 1 || node.nodeType === 3 || node.nodeType === 4;

  /** Where a child lies along the flow, or null when it has no box to say. */
  const extent = (node: Node): { left: number; right: number } | null => {
    if (isElement(node)) {
      if (LayoutWindow.defers(node) || isInset(node)) return null;
      const rect = boxOf(node);
      return rect && mapRect(rect);
    }
    if (!shown(node) || !node.nodeValue?.trim()) return null;
    const range = doc.createRange();
    range.selectNodeContents(node);
    const rect = boxOf(range);
    return rect && mapRect(rect);
  };
  /**
   * Whether `node` takes its place in the flow after its preceding siblings:
   * text, or an element neither floated nor positioned out of the flow.
   */
  const inFlow = (node: Node) => {
    if (!isElement(node)) return true;
    const style = doc.defaultView?.getComputedStyle(node);
    return !style || (style.float === "none" && style.position !== "absolute" && style.position !== "fixed");
  };
  /** Wholly before the viewport (wholly after it, `fromEnd`); null without a box. */
  const outsideOf = (node: Node, fromEnd: boolean): boolean | null => {
    const at = extent(node);
    return at && (fromEnd ? at.left > end : at.right < start);
  };
  /**
   * The first index (from the end: the last index) of `children` worth
   * visiting. Blocks in the flow follow one another along it, so in a long
   * run of children the ones wholly before the viewport (wholly after it,
   * `fromEnd`) form a prefix (a suffix) that a binary search skips; a child
   * without a box borrows the place of the nearest one with a box on the
   * searching side.
   *
   * A float is placed no higher than anything before it, yet its margins do
   * not collapse with its neighbours': it can start below the paragraph that
   * follows it and mislead the search. So the boundary found is carried on
   * past it until a child in the flow lies outside. What this cannot see is
   * a float taller than the blocks after it reaching back into view from
   * the skipped run, or an absolutely positioned box placed far from its
   * source; there the range is the visible content in the flow.
   */
  const searchFrom = (children: NodeListOf<ChildNode>, fromEnd: boolean): number => {
    const count = children.length;
    if (count < SEARCHED_CHILDREN) return fromEnd ? count - 1 : 0;
    const step = fromEnd ? -1 : 1;
    // Child `index`, or the nearest boxed child after it toward `bound`, lies outside.
    const outside = (index: number, bound: number): boolean => {
      for (let i = index; i !== bound; i += step) {
        const out = outsideOf(children[i]!, fromEnd);
        if (out !== null) return out;
      }
      return false;
    };
    let boundary: number;
    if (!fromEnd) {
      let low = 0,
        high = count;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (outside(middle, high)) low = middle + 1;
        else high = middle;
      }
      boundary = low;
    } else {
      let low = -1,
        high = count - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (outside(middle, low)) high = middle - 1;
        else low = middle;
      }
      boundary = high;
    }
    // Carry the boundary over what lies outside only by being out of the flow.
    for (let i = boundary - step; fromEnd ? i < count : i >= 0; i -= step) {
      const child = children[i]!;
      const out = outsideOf(child, fromEnd);
      if (out === false) boundary = i;
      else if (out && inFlow(child)) break;
    }
    return boundary;
  };
  /** A child in the flow past the viewport on the far side: no later sibling (earlier, `fromEnd`) is visible. */
  const beyond = (node: Node, fromEnd: boolean) => !!outsideOf(node, !fromEnd) && inFlow(node);

  /** The first node a walk in document order would accept under `container`. */
  const firstVisible = (container: Node): Node | null => {
    const children = container.childNodes;
    const searched = children.length >= SEARCHED_CHILDREN;
    for (let i = searchFrom(children, false); i < children.length; i++) {
      const child = children[i]!;
      if (!shown(child)) continue;
      const accept = acceptNode(child);
      if (accept === FILTER_ACCEPT) return child;
      if (accept === FILTER_SKIP && child.firstChild) {
        const found = firstVisible(child);
        if (found) return found;
      }
      if (searched && beyond(child, false)) return null;
    }
    return null;
  };
  /** The last node a walk in document order would accept under `container`: an accepted element's own children follow it. */
  const lastVisible = (container: Node): Node | null => {
    const children = container.childNodes;
    const searched = children.length >= SEARCHED_CHILDREN;
    for (let i = searchFrom(children, true); i >= 0; i--) {
      const child = children[i]!;
      if (!shown(child)) continue;
      const accept = acceptNode(child);
      if (accept !== FILTER_REJECT && child.firstChild) {
        const found = lastVisible(child);
        if (found) return found;
      }
      if (accept === FILTER_ACCEPT) return child;
      if (searched && beyond(child, true)) return null;
    }
    return null;
  };

  // we're only interested in the first and last visible nodes
  const first = firstVisible(doc.body);
  // A page can hold nothing but the rest of a long inset. Its place is where
  // the inset stands, which is what keeps the page across another layout.
  const insets = first ? null : visibleInsets(doc, start, end, mapRect);
  if (insets) return insets;
  const from = first ?? doc.body;
  const to = (from === doc.body ? null : lastVisible(doc.body)) ?? from;

  // Compare glyph extents, not collapsed carets: every character on a scrolled
  // line has the same top, and choosing its last caret drifts on every restore.
  const startOffset =
    from.nodeType === 1
      ? 0
      : firstMatchingOffset(
          from.nodeValue?.length ?? 0,
          (offset) => mapRect(getBoundingClientRect(makeRange(doc, from, 0, offset + 1))).right > start,
        );
  const endOffset =
    to.nodeType === 1
      ? 0
      : firstMatchingOffset(
          to.nodeValue?.length ?? 0,
          (offset) => mapRect(getBoundingClientRect(makeRange(doc, to, offset, to.nodeValue?.length ?? 0))).left >= end,
        );

  const range = doc.createRange();
  range.setStart(from, startOffset);
  range.setEnd(to, endOffset);
  return range;
};

export const selectionIsBackward = (sel: Selection): boolean => {
  if (!sel.anchorNode || !sel.focusNode) return false;
  const range = document.createRange();
  range.setStart(sel.anchorNode, sel.anchorOffset);
  range.setEnd(sel.focusNode, sel.focusOffset);
  return range.collapsed;
};

export const setSelectionTo = (target: Anchor | null, collapse: -1 | 0 | 1) => {
  if (target === null || typeof target === "number") return;
  let range: Range;
  if ("startContainer" in target) range = target.cloneRange();
  else {
    range = target.ownerDocument.createRange();
    range.selectNode(target);
  }
  if (range) {
    const sel = range.startContainer.ownerDocument?.defaultView?.getSelection();
    if (sel) {
      sel.removeAllRanges();
      if (collapse === -1) range.collapse(true);
      else if (collapse === 1) range.collapse();
      sel.addRange(range);
    }
  }
};

export const getDirection = (doc: Document) => {
  const { defaultView } = doc;
  if (!defaultView) throw new Error("Page document has no window");
  const { writingMode, direction } = defaultView.getComputedStyle(doc.body);
  const vertical = writingMode === "vertical-rl" || writingMode === "vertical-lr";
  const rtl = doc.body.dir === "rtl" || direction === "rtl" || doc.documentElement.dir === "rtl";
  // Lines that run down the page have no left and right to begin at.
  return { vertical, rtl: rtl && !vertical };
};

export const getBackground = (doc: Document): string => {
  if (!doc.defaultView) throw new Error("Page document has no window");
  const bodyStyle = doc.defaultView.getComputedStyle(doc.body);
  return bodyStyle.backgroundColor === "rgba(0, 0, 0, 0)" && bodyStyle.backgroundImage === "none"
    ? doc.defaultView.getComputedStyle(doc.documentElement).background
    : bodyStyle.background;
};

export const makeMarginals = (length: number, part: string) =>
  Array.from({ length }, () => {
    const div = document.createElement("div");
    const child = document.createElement("div");
    div.append(child);
    child.setAttribute("part", part);
    return div;
  });

/** Set `!important` inline styles; a value already in place is left alone, so repeating a pass invalidates nothing. */
export const setStylesImportant = (el: HTMLElement | SVGElement, styles: Record<string, string>) => {
  const { style } = el;
  for (const [k, v] of Object.entries(styles))
    if (style.getPropertyValue(k) !== v || style.getPropertyPriority(k) !== "important")
      style.setProperty(k, v, "important");
};
