/**
 * Composed-tree helpers for the page runtime. The plugin records every shadow
 * root, closed ones included, in `window[SHADOW_ROOTS_GLOBAL]`; open roots are
 * also reachable without it.
 */
import { SHADOW_ROOTS_GLOBAL } from "../globals";

type ShadowRegistry = WeakMap<Element, ShadowRoot>;

/**
 * Elements from another frame belong to another realm, where `instanceof`
 * against this window's constructors fails; test node types instead.
 */
export function isElement(node: Node | null | undefined): node is Element {
  return node?.nodeType === Node.ELEMENT_NODE;
}

export function shadowRootOf(element: Element): ShadowRoot | null {
  if (element.shadowRoot) return element.shadowRoot;
  const view = element.ownerDocument.defaultView as (Window & { [SHADOW_ROOTS_GLOBAL]?: ShadowRegistry }) | null;
  return view?.[SHADOW_ROOTS_GLOBAL]?.get(element) ?? null;
}

/** The parent in the composed tree: across shadow boundaries, not into frames. */
export function composedParent(node: Node): Element | null {
  if (isElement(node) && node.assignedSlot) return node.assignedSlot;
  const parent = node.parentNode;
  if (!parent) return null;
  if (parent.nodeType === Node.DOCUMENT_FRAGMENT_NODE) return (parent as ShadowRoot).host ?? null;
  return parent.nodeType === Node.ELEMENT_NODE ? (parent as Element) : null;
}

/** Whether `node` is `ancestor` or below it in the composed tree. */
export function composedContains(ancestor: Element, node: Node): boolean {
  for (let current: Node | null = node; current; current = composedParent(current)) {
    if (current === ancestor) return true;
  }
  return false;
}

/**
 * The rendered children of `node`: a shadow host's shadow tree, a slot's
 * assigned nodes (or its fallback content), the light children otherwise.
 */
export function composedChildren(node: Node): Node[] {
  if (isElement(node)) {
    const root = shadowRootOf(node);
    if (root) return Array.from(root.childNodes);
    if (node.localName === "slot") {
      const assigned = (node as HTMLSlotElement).assignedNodes();
      if (assigned.length > 0) return assigned;
    }
  }
  return Array.from(node.childNodes);
}

/**
 * Every element below `scope` (not `scope` itself), descending into light
 * children and shadow trees alike, in document order with a host's shadow
 * tree before its light children. Frames are not entered.
 */
export function descendants(scope: Document | Element): Element[] {
  const result: Element[] = [];
  const stack: Node[] = [];
  const push = (parent: Node) => {
    const children: Node[] = Array.from(parent.childNodes);
    if (isElement(parent)) {
      const root = shadowRootOf(parent);
      if (root) children.unshift(...Array.from(root.childNodes));
    }
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  };
  push(scope);
  while (stack.length > 0) {
    const node = stack.pop() as Node;
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    result.push(node as Element);
    push(node);
  }
  return result;
}

export function normalizeText(text: string): string {
  return text.replace(/[\s\u200b]+/g, " ").trim();
}

const SKIPPED_TEXT = new Set(["script", "style", "noscript", "template", "head"]);
const SKIPPED_TEXT_SELECTOR = [...SKIPPED_TEXT].join(", ");

/**
 * Whether the element's text is never rendered: it is, or lies inside, a
 * script, a style or the document's head (whose `<title>` names the
 * document, not a place on the page).
 */
export function inUnrenderedText(element: Element): boolean {
  return element.closest(SKIPPED_TEXT_SELECTOR) !== null;
}

/** Text content in the composed tree (shadow content instead of light children). */
export function composedText(node: Node, cache?: Map<Node, string>): string {
  const cached = cache?.get(node);
  if (cached !== undefined) return cached;
  let text: string;
  if (node.nodeType === Node.TEXT_NODE) {
    text = (node as Text).data;
  } else if (isElement(node) && SKIPPED_TEXT.has(node.localName)) {
    text = "";
  } else {
    text = composedChildren(node)
      .map((child) => composedText(child, cache))
      .join("");
  }
  cache?.set(node, text);
  return text;
}

/**
 * A range over the element's text, or over the first occurrence of `text` in
 * it. Matching collapses whitespace runs as rendered text does, so a phrase
 * matches across source line breaks and inline element boundaries.
 */
export function textRange(element: Element, text?: string): Range | null {
  const doc = element.ownerDocument;
  const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      for (let parent = node.parentElement; parent && parent !== element; parent = parent.parentElement) {
        if (SKIPPED_TEXT.has(parent.localName)) return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  // The collapsed text, and for each of its characters the text node and offset it came from.
  let collapsed = "";
  const origins: [Text, number][] = [];
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    for (let offset = 0; offset < node.data.length; offset++) {
      const char = node.data[offset];
      if (/[\s\u200b]/.test(char)) {
        if (collapsed === "" || collapsed.endsWith(" ")) continue;
        collapsed += " ";
      } else {
        collapsed += char;
      }
      origins.push([node, offset]);
    }
  }
  const wanted = text === undefined ? collapsed.trim() : normalizeText(text);
  if (wanted === "") return null;
  const start = collapsed.indexOf(wanted);
  if (start < 0) return null;
  const [startNode, startOffset] = origins[start];
  const [endNode, endOffset] = origins[start + wanted.length - 1];
  const range = doc.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset + 1);
  return range;
}

/**
 * Hidden by style: display none (here or above), visibility hidden, or
 * content-visibility. A `display: contents` element has no box of its own,
 * which `checkVisibility` reports as hidden, so it is judged by its parent.
 */
export function isHiddenByStyle(element: Element): boolean {
  let target: Element | null = element;
  while (target && styleOf(target)?.display === "contents") target = composedParent(target);
  if (!target) return false;
  const checkVisibility = (target as Element & { checkVisibility?: (options?: object) => boolean }).checkVisibility;
  if (typeof checkVisibility === "function") return !checkVisibility.call(target, { visibilityProperty: true });
  for (let current: Element | null = target; current; current = composedParent(current)) {
    if (styleOf(current)?.display === "none") return true;
  }
  return styleOf(target)?.visibility !== "visible";
}

function styleOf(element: Element): CSSStyleDeclaration | undefined {
  return element.ownerDocument.defaultView?.getComputedStyle(element);
}

/**
 * Scrolls the element into view unless it already shows whole: out of the
 * viewport, or clipped by an ancestor that scrolls or clips its overflow (a
 * list scrolled past it). The engine decides what clips, containing blocks
 * and fixed positioning included; every Tauri webview implements
 * `scrollIntoViewIfNeeded`, and the fallback covers the viewport alone.
 */
export function scrollIntoViewIfNeeded(element: Element): void {
  const scrollable = element as Element & { scrollIntoViewIfNeeded?: (centerIfNeeded?: boolean) => void };
  if (typeof scrollable.scrollIntoViewIfNeeded === "function") {
    scrollable.scrollIntoViewIfNeeded(true);
    return;
  }
  if (!isInViewport(element)) {
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" as ScrollBehavior });
  }
}

/** Visible in the sense of Playwright: rendered with a non-empty box. */
export function isVisible(element: Element): boolean {
  if (!element.isConnected || isHiddenByStyle(element)) return false;
  if (styleOf(element)?.display === "contents") return Array.from(element.children).some(isVisible);
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const frame = element.ownerDocument.defaultView?.frameElement;
  return frame ? isVisible(frame) : true;
}

export function isDisabled(element: Element): boolean {
  if ((element as HTMLButtonElement).disabled === true) return true;
  if (element.matches(":disabled")) return true;
  for (let current: Element | null = element; current; current = composedParent(current)) {
    if (current.getAttribute("aria-disabled") === "true") return true;
  }
  return false;
}

export function isEditable(element: Element): boolean {
  if (element.localName === "input" || element.localName === "textarea") {
    const control = element as HTMLInputElement;
    return !control.readOnly && !control.disabled;
  }
  return (element as HTMLElement).isContentEditable === true;
}

/** Offset of a frame's viewport in the top-level viewport. */
export function frameOffset(element: Element): { x: number; y: number } {
  let x = 0;
  let y = 0;
  let frame = element.ownerDocument.defaultView?.frameElement ?? null;
  while (frame) {
    const rect = frame.getBoundingClientRect();
    const style = frame.ownerDocument.defaultView?.getComputedStyle(frame);
    x += rect.left + parseFloat(style?.borderLeftWidth ?? "0") + parseFloat(style?.paddingLeft ?? "0");
    y += rect.top + parseFloat(style?.borderTopWidth ?? "0") + parseFloat(style?.paddingTop ?? "0");
    frame = frame.ownerDocument.defaultView?.frameElement ?? null;
  }
  return { x, y };
}

/**
 * Whether part of the element is on screen: its box clipped by every
 * scrolling or clipping ancestor, by the frames it sits in, and by the
 * window's viewport. Paginated layouts (CSS columns) place pages beside each other,
 * so a paragraph on another page is visible but not in the viewport.
 */
export function isInViewport(element: Element): boolean {
  if (!isVisible(element)) return false;
  const rect = element.getBoundingClientRect();
  let left = rect.left;
  let top = rect.top;
  let right = rect.right;
  let bottom = rect.bottom;
  let current: Element | null = element;
  for (;;) {
    for (let parent = current ? composedParent(current) : null; parent; parent = composedParent(parent)) {
      const style = styleOf(parent);
      if (!style || (style.overflowX === "visible" && style.overflowY === "visible")) continue;
      const clip = parent.getBoundingClientRect();
      left = Math.max(left, clip.left);
      top = Math.max(top, clip.top);
      right = Math.min(right, clip.right);
      bottom = Math.min(bottom, clip.bottom);
    }
    const view = (current as Element).ownerDocument.defaultView as Window;
    left = Math.max(left, 0);
    top = Math.max(top, 0);
    right = Math.min(right, view.innerWidth);
    bottom = Math.min(bottom, view.innerHeight);
    if (right <= left || bottom <= top) return false;
    const frame = view.frameElement;
    if (!frame) return true;
    // Continue in the embedding document, in its coordinates.
    const box = frame.getBoundingClientRect();
    const frameStyle = styleOf(frame);
    const dx = box.left + parseFloat(frameStyle?.borderLeftWidth ?? "0") + parseFloat(frameStyle?.paddingLeft ?? "0");
    const dy = box.top + parseFloat(frameStyle?.borderTopWidth ?? "0") + parseFloat(frameStyle?.paddingTop ?? "0");
    left += dx;
    right += dx;
    top += dy;
    bottom += dy;
    current = frame;
  }
}

/** The deepest element at a point of `doc`'s viewport, inside shadow trees too. */
export function deepElementFromPoint(doc: Document, x: number, y: number): Element | null {
  let hit = doc.elementFromPoint(x, y);
  while (hit) {
    const root = shadowRootOf(hit);
    if (!root) break;
    const inner = root.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

/**
 * Why a point of `doc`'s viewport would not reach `doc`, judged in every
 * embedding document: an element drawn over the frame there, or the point
 * falling outside an embedding viewport. Null when the pointer gets through.
 */
export function frameObstruction(doc: Document, x: number, y: number): string | null {
  let view = doc.defaultView;
  let px = x;
  let py = y;
  while (view?.frameElement) {
    const frame = view.frameElement;
    const box = frame.getBoundingClientRect();
    const style = styleOf(frame);
    px += box.left + parseFloat(style?.borderLeftWidth ?? "0") + parseFloat(style?.paddingLeft ?? "0");
    py += box.top + parseFloat(style?.borderTopWidth ?? "0") + parseFloat(style?.paddingTop ?? "0");
    const outer = frame.ownerDocument;
    const hit = deepElementFromPoint(outer, px, py);
    if (!hit) return `the point lies outside the viewport around ${describeElement(frame)}`;
    if (hit !== frame) return `${describeElement(hit)} covers ${describeElement(frame)} there`;
    view = outer.defaultView;
  }
  return null;
}

/** The focused element, through shadow roots and same-origin frames. */
export function deepActiveElement(doc: Document): Element | null {
  let active: Element | null = doc.activeElement;
  for (;;) {
    if (!active) return null;
    if (active.localName === "iframe" || active.localName === "frame") {
      const inner = frameDocument(active);
      if (inner?.activeElement && inner.activeElement !== inner.body) {
        active = inner.activeElement;
        continue;
      }
      return active;
    }
    const root = shadowRootOf(active);
    if (root?.activeElement) {
      active = root.activeElement;
      continue;
    }
    return active;
  }
}

export function frameDocument(frame: Element): Document | null {
  try {
    return (frame as HTMLIFrameElement).contentDocument;
  } catch {
    return null;
  }
}

/** A short description of an element for messages: `button.primary "Import"`. */
export function describeElement(element: Element): string {
  const id = element.id ? `#${element.id}` : "";
  const classes = Array.from(element.classList)
    .slice(0, 2)
    .map((name) => `.${name}`)
    .join("");
  const text = normalizeText(composedText(element)).slice(0, 40);
  return `<${element.localName}${id}${classes}>${text ? ` "${text}"` : ""}`;
}
