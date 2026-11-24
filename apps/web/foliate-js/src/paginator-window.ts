// READAWARE: lay a long section out a part at a time.
//
// The paginator shows one source document per section, and a browser lays a
// document out whole: a 400 kB chapter costs the same to open at its first
// line as it does to read to its end. This module keeps most of such a
// document out of the layout tree until it is wanted.
//
// The document's flow is cut into chunks: the block children of its block
// containers, in document order. A chunk outside the window carries a
// `data-foliate-defer` marker, styled `display: none` by one injected sheet;
// no node is moved, wrapped or removed, so CFIs, annotations and links keep
// their source paths. The window is one run of consecutive chunks that are
// laid out. It opens around the place the reader is taken to and only ever
// grows, a batch at a time, until it holds the whole document. From then on
// nothing of this module is left in the page.
//
// What the callers rely on:
//
// - Paginated flow fills columns in order, so a page is only right when
//   everything before it since the last forced column break is laid out:
//   there a run starts at the document's first chunk or at a chapter that
//   opens on such a break (see `breakStarts`), and grows backward only from
//   one of those to the one before it.
// - In scrolled flow blocks do not depend on what precedes them, so the
//   window may start anywhere and grow both ways. Growing it backward moves
//   what is on screen; the paginator holds the reader's place across it.
// - Lists and tables are never cut (their numbering and column widths belong
//   to the whole), and neither is a container that mixes text with blocks.

const DEFER = "data-foliate-defer";
/**
 * On the containers of a paginated run that starts at a chapter break: their
 * block-start padding, border and margin belong to the document's first page,
 * which content after a forced break never sees (see `breakStarts`). Layered,
 * so it overrides a reader or publisher stylesheet's `!important` too.
 */
const EDGE = "data-foliate-edge";
const EDGE_PROPERTIES = ["padding-block-start", "border-block-start-width", "margin-block-start"];
const SHEET_ID = "foliate-defer";
const SHEET = `[${DEFER}] { display: none !important; }
@layer foliate-edge { [${EDGE}] { ${EDGE_PROPERTIES.map((property) => `${property}: 0 !important;`).join(" ")} } }`;

/** Containers whose block children may be laid out separately. */
const CONTAINERS = new Set(["body", "div", "section", "article", "main"]);
const MEDIA = "img, svg, video, canvas, image, object, iframe, audio";
/** What a picture counts for when text is weighed: about a short paragraph's room. */
const MEDIA_WEIGHT = 400;
/** Fewer chunks than this leave nothing worth deferring. */
const MIN_CHUNKS = 24;

/** Block-level boxes: the ones that stack in a block container. */
const blockLevel = (display: string) =>
  display === "block" ||
  display === "flow-root" ||
  display === "list-item" ||
  display === "table" ||
  display === "flex" ||
  display === "grid";

const hasText = (node: Node) => node.nodeType === 3 || node.nodeType === 4;

/**
 * A break before a block-level box (it does not apply to inline ones) that
 * forces one between columns. Only `column` does: `page` and `always` break
 * no column, in Blink or WebKit.
 */
const forcesBreak = (style: CSSStyleDeclaration) =>
  blockLevel(style.display) &&
  (style.breakBefore || style.getPropertyValue("-webkit-column-break-before")) === "column";
/** `break-after` values that ask for a page. Met by a column break, Blink then breaks no column at all. */
const PAGE_BREAKS = new Set(["always", "page", "left", "right", "recto", "verso"]);
/** A block in the flow, or one only deferred: what the content before a break ends with. */
const flowBlock = (element: Element, win: Window) => {
  if (element.hasAttribute(DEFER)) return true;
  const style = win.getComputedStyle(element);
  return (
    blockLevel(style.display) && style.float === "none" && style.position !== "absolute" && style.position !== "fixed"
  );
};
/**
 * Whether what precedes `element` ends asking for a page break: the break
 * point before it also holds the `break-after` of the previous block (and of
 * that block's last ones, which propagate to its end); when `element` is the
 * first block of its container, the break point is the container's start.
 */
const followsPageBreak = (element: Element, win: Window) => {
  const body = element.ownerDocument.body;
  for (let node: Element = element; node !== body; ) {
    let previous = node.previousElementSibling;
    while (previous && !flowBlock(previous, win)) previous = previous.previousElementSibling;
    if (previous) {
      for (let last: Element | null = previous; last; ) {
        if (PAGE_BREAKS.has(win.getComputedStyle(last).breakAfter)) return true;
        let child: Element | null = last.lastElementChild;
        while (child && !flowBlock(child, win)) child = child.previousElementSibling;
        last = child;
      }
      return false;
    }
    if (!node.parentElement) return false;
    node = node.parentElement;
  }
  return false;
};
/** Whether nothing at all is laid out between the start of `from` and the start of `to`, which follows it. */
const startsTogether = (from: Element, to: Element) => {
  const range = from.ownerDocument.createRange();
  range.setStartBefore(from);
  range.setEndBefore(to);
  return !range.toString().trim() && !range.cloneContents().querySelector(MEDIA);
};

/**
 * Collect the chunks of `root`: its block children, descending into block
 * children that are themselves plain block containers. False when `root` is
 * not a block container whose children can be laid out one without the other.
 */
function chunksOf(root: Element, win: Window, into: Element[]): boolean {
  const blocks: Element[] = [];
  for (const node of root.childNodes) {
    if (hasText(node)) {
      // Text between the blocks belongs to a line that those blocks interrupt.
      if (node.nodeValue?.trim()) return false;
      continue;
    }
    if (node.nodeType !== 1) continue;
    const element = node as Element;
    const name = element.localName;
    if (name === "script" || name === "style" || name === "link" || name === "template") continue;
    const display = win.getComputedStyle(element).display;
    if (display === "none") continue;
    if (blockLevel(display)) {
      blocks.push(element);
      continue;
    }
    // An inline box with nothing in it (an empty link target, a stray line
    // break) joins no line of text; anything else makes this a paragraph.
    if (element.textContent?.trim() || element.matches(MEDIA) || element.querySelector(MEDIA)) return false;
  }
  for (const block of blocks) {
    const before = into.length;
    if (CONTAINERS.has(block.localName) && block.childElementCount > 1 && chunksOf(block, win, into)) continue;
    // Not a container to cut: whatever its own blocks added is taken back.
    into.length = before;
    into.push(block);
  }
  return true;
}

export class LayoutWindow {
  /** Chunks in document order. */
  readonly #chunks: Element[];
  /** `#before[i]` is the weight of every chunk before `i`; one entry more than there are chunks. */
  readonly #before: number[];
  readonly #positions = new Map<Element, number>();
  /** The laid-out run is `[#from, #to)`. */
  #from = 0;
  #to = 0;
  /** The chunks a run may start at, ascending; any chunk when undefined. */
  #starts: number[] | undefined;
  /** The containers whose block-start edges are taken away (see EDGE). */
  #edges: Element[] = [];

  private constructor(chunks: Element[], weights: number[]) {
    this.#chunks = chunks;
    this.#before = [0];
    for (const [index, chunk] of chunks.entries()) {
      this.#positions.set(chunk, index);
      this.#before.push(this.#before[index]! + weights[index]!);
    }
    this.#to = chunks.length;
  }

  /**
   * A window over `doc`, or null when the document is too short to be worth
   * one (`least` is the weight below which it is laid out whole) or its flow
   * cannot be cut. Reads computed styles; call it once they are in place.
   */
  static over(doc: Document, least: number): LayoutWindow | null {
    const win = doc.defaultView;
    if (!win || !doc.body) return null;
    // Cheap, and settles most documents: a chapter of ordinary length.
    if ((doc.body.textContent?.length ?? 0) < least) return null;
    const chunks: Element[] = [];
    if (!chunksOf(doc.body, win, chunks) || chunks.length < MIN_CHUNKS) return null;
    const weights = chunks.map(
      (chunk) =>
        (chunk.textContent?.length ?? 0) +
        MEDIA_WEIGHT * (chunk.matches(MEDIA) ? 1 : chunk.querySelectorAll(MEDIA).length),
    );
    const layout = new LayoutWindow(chunks, weights);
    if (layout.weight < least) return null;
    if (!doc.getElementById(SHEET_ID)) {
      const sheet = doc.createElement("style");
      sheet.id = SHEET_ID;
      sheet.textContent = SHEET;
      (doc.head ?? doc.documentElement).append(sheet);
    }
    return layout;
  }

  /** Whether `element` is kept out of the layout tree for now. */
  static defers(element: Element): boolean {
    return element.hasAttribute(DEFER);
  }

  /** The weight of the whole document: its text, with pictures counted as text. */
  get weight() {
    return this.#before[this.#chunks.length]!;
  }
  /**
   * The weight laid out so far, and the weight still deferred before it: what
   * progress is estimated from. Weight says nothing about whether chunks are
   * waiting (an empty block weighs nothing); `waits` does.
   */
  get laidOut() {
    return this.#before[this.#to]! - this.#before[this.#from]!;
  }
  get weightBefore() {
    return this.#before[this.#from]!;
  }
  /** Whether any chunk is still deferred before (`dir` -1) or after (1) the laid-out run. */
  waits(dir: -1 | 1): boolean {
    return dir < 0 ? this.#from > 0 : this.#to < this.#chunks.length;
  }
  get complete() {
    return this.#from === 0 && this.#to === this.#chunks.length;
  }
  /** The chunks laid out, in document order. */
  get laidOutChunks(): Element[] {
    return this.#chunks.slice(this.#from, this.#to);
  }
  /** The first and last chunks laid out: where the window ends in the document. */
  get first(): Element | undefined {
    return this.#chunks[this.#from];
  }
  get last(): Element | undefined {
    return this.#chunks[this.#to - 1];
  }

  /**
   * The chunk holding `node`, or the first chunk after it when it lies
   * between chunks; the chunk count when it follows them all.
   */
  indexOf(node: Node): number {
    for (let ancestor: Node | null = node; ancestor; ancestor = ancestor.parentNode) {
      const index = ancestor.nodeType === 1 ? this.#positions.get(ancestor as Element) : undefined;
      if (index !== undefined) return index;
    }
    let low = 0,
      high = this.#chunks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.#chunks[middle]!.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** How `node` lies to the laid-out run: before it (-1), inside it (0) or after it (1). */
  side(node: Node): -1 | 0 | 1 {
    const index = this.indexOf(node);
    return index < this.#from ? -1 : index >= this.#to ? 1 : 0;
  }

  /** Whether content from `start` on (the document's start when omitted) still waits before the run. */
  waitsBefore(start?: Node): boolean {
    return (start ? this.indexOf(start) : 0) < this.#from;
  }
  /** Whether content up to `end` (the document's end when omitted) still waits after the run. */
  waitsAfter(end?: Node): boolean {
    return this.#to < (end ? this.indexOf(end) : this.#chunks.length);
  }

  /**
   * The chunks after which paginated layout does not depend on what precedes
   * them: the first, and those `elements` (chapter starts) that open on a
   * forced column break. The break must be forced in the computed style, not
   * merely in the markup, and not be met by a page break the content before
   * it asks for (see followsPageBreak); nothing may be laid out between the
   * chunk's start and the element's. A run starting at one lays it out as the
   * document's first content; what that adds (its containers' block-start
   * edges) is taken away while it does (see EDGE).
   */
  breakStarts(elements: readonly Element[]): number[] {
    const starts = new Set([0]);
    for (const element of elements) {
      const index = this.indexOf(element);
      const chunk = this.#chunks[index];
      const win = element.ownerDocument.defaultView;
      if (!chunk || !win || index === 0) continue;
      // The outer of the two starts with the other; the forced break may sit
      // on either, or on anything between them (it propagates to the start
      // of the container whose first child carries it).
      const outer = chunk.contains(element) ? chunk : element;
      const inner = outer === chunk ? element : chunk;
      if (!outer.contains(inner) || (inner !== outer && !startsTogether(outer, inner))) continue;
      let forced = false;
      for (let node: Element | null = inner; node && !forced; node = node === outer ? null : node.parentElement)
        forced = forcesBreak(win.getComputedStyle(node));
      if (forced && !followsPageBreak(outer, win)) starts.add(index);
    }
    return [...starts].sort((a, b) => a - b);
  }
  /**
   * Allow a run to start only at `starts` (ascending, the first chunk among
   * them), or anywhere when undefined. A run that does not start at one
   * grows back to the one before it; what joined is returned.
   */
  restrictStarts(starts: number[] | undefined): Element[] {
    this.#starts = starts;
    const from = this.#snap(this.#from);
    return this.#admit(from, this.#from);
  }
  /** Whether the run starts where it may (see `restrictStarts`). */
  get startsAtBreak(): boolean {
    return this.#snap(this.#from) === this.#from;
  }
  /** The last chunk at or before `index` a run may start at. */
  #snap(index: number): number {
    const starts = this.#starts;
    if (!starts) return index;
    let start = 0;
    for (const candidate of starts) {
      if (candidate > index) break;
      start = candidate;
    }
    return start;
  }

  /**
   * Open the window on the chunks around `index`: `before` and `after` are
   * the weights to lay out on each side of it, the run then reaching back to
   * where it may start (see `restrictStarts`). Everything else is deferred.
   * A window opens once, over a document that is laid out whole.
   */
  open(index: number, before: number, after: number) {
    const count = this.#chunks.length;
    const at = Math.max(0, Math.min(count - 1, index));
    let from = at,
      to = at + 1;
    while (from > 0 && this.#before[at]! - this.#before[from]! < before) from--;
    from = this.#snap(from);
    while (to < count && this.#before[to]! - this.#before[at + 1]! < after) to++;
    for (let i = 0; i < from; i++) this.#chunks[i]!.setAttribute(DEFER, "");
    for (let i = to; i < count; i++) this.#chunks[i]!.setAttribute(DEFER, "");
    this.#from = from;
    this.#to = to;
    this.#settleStart();
  }

  /**
   * Bring `weight` more of the document into the layout tree at the window's
   * start (`dir` -1) or end (1). Returns the chunks that joined, in document
   * order; none when that side is exhausted.
   */
  grow(dir: -1 | 1, weight: number): Element[] {
    const count = this.#chunks.length;
    if (dir > 0) {
      const from = this.#to;
      let to = from;
      while (to < count && (to === from || this.#before[to]! - this.#before[from]! < weight)) to++;
      return this.#admit(from, to);
    }
    const to = this.#from;
    let from = to;
    while (from > 0 && (from === to || this.#before[to]! - this.#before[from]! < weight)) from--;
    return this.#admit(this.#snap(from), to);
  }

  /** Grow the window until it holds chunk `index`, with `margin` more weight beyond it. */
  growTo(index: number, margin: number): Element[] {
    const count = this.#chunks.length;
    const at = Math.max(0, Math.min(count - 1, index));
    if (at >= this.#to) {
      let to = at + 1;
      while (to < count && this.#before[to]! - this.#before[at + 1]! < margin) to++;
      return this.#admit(this.#to, to);
    }
    if (at < this.#from) {
      let from = at;
      while (from > 0 && this.#before[at]! - this.#before[from]! < margin) from--;
      return this.#admit(this.#snap(from), this.#from);
    }
    return [];
  }

  /** Lay out everything that is still waiting. */
  growToAll(): Element[] {
    return [...this.#admit(0, this.#from), ...this.#admit(this.#to, this.#chunks.length)];
  }

  #admit(from: number, to: number): Element[] {
    const joined = this.#take(from, to);
    return [...joined, ...this.#settleStart()];
  }
  #take(from: number, to: number): Element[] {
    if (from >= to) return [];
    const joined = this.#chunks.slice(from, to);
    for (const chunk of joined) chunk.removeAttribute(DEFER);
    this.#from = Math.min(this.#from, from);
    this.#to = Math.max(this.#to, to);
    return joined;
  }
  /**
   * Take the block-start edges of the run's containers away while it starts
   * at a chapter break, and give them back once it does not. A container
   * whose edge stays (an inline style the sheet cannot override) makes that
   * start no break: the run reaches back to the one before it. Returns what
   * joined for that.
   */
  #settleStart(): Element[] {
    const joined: Element[] = [];
    for (;;) {
      for (const edge of this.#edges) edge.removeAttribute(EDGE);
      this.#edges = [];
      const first = this.#chunks[this.#from];
      const win = first?.ownerDocument.defaultView;
      if (!this.#starts || this.#from === 0 || !first || !win) return joined;
      const body = first.ownerDocument.body;
      for (let node = first.parentElement; node; node = node === body ? null : node.parentElement) {
        node.setAttribute(EDGE, "");
        this.#edges.push(node);
      }
      const cleared = this.#edges.every((edge) => {
        const style = win.getComputedStyle(edge);
        return EDGE_PROPERTIES.every((property) => !parseFloat(style.getPropertyValue(property)));
      });
      if (cleared) return joined;
      const from = this.#from;
      this.#starts = this.#starts.filter((start) => start !== from);
      joined.push(...this.#take(this.#snap(from), from));
    }
  }
}
