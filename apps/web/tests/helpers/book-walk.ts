/**
 * A book read from cover to cover by turning its pages: the next page until the
 * engine says there is none, then back to the first. What holds for every book,
 * however its files were made:
 *
 * - a turn moves the reader on, or says that the book ends here. A turn that
 *   fails, hangs or leaves them where they were is the page that will not turn;
 * - no page comes twice, and no chapter of the reading order is passed over;
 * - every line of text the book shows is on some page, whole and uncovered;
 * - what the caller knows to be in the book is in the chapters that came by.
 *
 * It looks at what stands on the screen, not at the engine's own account of it,
 * and needs a page with a layout engine: the `messy-books` runtime suite walks
 * made-up books, `run-corpus-probe.ts --walk` walks a folder of real ones.
 */
import type { View } from "@foliate/view";

export type WalkProblem = {
  kind: "stuck" | "failed" | "hung" | "repeated" | "skipped" | "blank" | "unseen" | "lost";
  /** The section of the reading order it is about. */
  index: number;
  message: string;
};

export type Walk = {
  /** Pages (or screens, in scrolled flow) from the first to the last. */
  pages: number;
  /** Pages back from the last to the first. */
  pagesBack: number;
  /** Sections shown, in the order they came. */
  sections: number[];
  problems: WalkProblem[];
  /** The walk ended for lack of time, not because the book ended. */
  unfinished: boolean;
};

export type WalkOptions = {
  /** How long one turn may take. */
  turnMs?: number;
  /** When to give up on a long book. */
  budgetMs?: number;
  /** Blank pages in a row before it is a complaint: a turn that shows nothing new looks like one that did nothing. */
  blankRun?: number;
  /** Also turn back to the first page. */
  back?: boolean;
  /** Look for text that is on no page. */
  text?: boolean;
  /** Words the book holds: a chapter that lost its text on the way in has nothing that could be missed. */
  words?: readonly string[];
  /** Problems after which the walk stops. */
  most?: number;
};

const SHOWN = "img, svg, video, canvas, object, iframe, audio, hr, math, input, button";
/** Text of these never stands on a page by itself. */
const UNSEEN_TEXT = "script, style, title, noscript, template, rt, rp, svg, math, video, audio, object, iframe, select";

class TimedOut extends Error {}

/** `promise`, or a failure once it has been waited for that long. */
export async function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TimedOut(`no answer in ${ms} ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const frames = (count: number) =>
  new Promise<void>((resolve) => {
    const step = () => (count-- > 0 ? requestAnimationFrame(step) : resolve());
    step();
  });

type Box = { left: number; top: number; right: number; bottom: number };
const overlap = (a: Box, b: Box): Box => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});
const empty = (box: Box) => box.right - box.left < 1 || box.bottom - box.top < 1;

/** The part of a section's frame that shows, in the frame's own coordinates: the page, less what the engine clips away. */
function shownArea(frame: HTMLElement, page: Box): Box {
  const at = frame.getBoundingClientRect();
  const insets = /^inset\(([^)]*)\)$/
    .exec(frame.style.clipPath)?.[1]
    ?.split(/\s+/)
    .map((value) => parseFloat(value) || 0);
  const [top = 0, right = top, bottom = top, left = right] = insets ?? [];
  const shown = overlap(page, {
    left: at.left + left,
    top: at.top + top,
    right: at.right - right,
    bottom: at.bottom - bottom,
  });
  return {
    left: shown.left - at.left,
    top: shown.top - at.top,
    right: shown.right - at.left,
    bottom: shown.bottom - at.top,
  };
}

/** The boxes of a text's first and last letters: between them everything else. */
function endsOf(node: Text): DOMRect[] {
  const first = node.data.search(/\S/);
  const last = node.data.search(/\S\s*$/);
  const range = node.ownerDocument.createRange();
  return [...new Set([first, last])].flatMap((offset) => {
    // A letter outside the basic plane is two units, and has no box of its own by halves.
    const from = /[\uDC00-\uDFFF]/.test(node.data[offset]!) ? offset - 1 : offset;
    range.setStart(node, Math.max(0, from));
    range.setEnd(node, Math.min(node.length, from + (/[\uD800-\uDBFF]/.test(node.data[from]!) ? 2 : 1)));
    const rect = [...range.getClientRects()].find((box) => box.width > 0 && box.height > 0);
    return rect ? [rect] : [];
  });
}

/** A text with parts still to be seen: 0 its first letter, 1 its last. */
type Unseen = { ends: Set<number> /** It has been laid out where a reader could see it. */; laidOut: boolean };

/** What a section still has to show. */
class Section {
  readonly #unseen = new Map<Text, Unseen>();
  /** The parts of it that were on the screen, one for each page. */
  readonly shown: Box[] = [];
  /** `before` is the same section from when it was last open: what was seen then has been seen. */
  constructor(
    readonly doc: Document,
    readonly index: number,
    before?: Section,
  ) {
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, (node) =>
      !/\S/.test((node as Text).data) || node.parentElement?.closest(UNSEEN_TEXT)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      this.#unseen.set(node as Text, { ends: new Set([0, 1]), laidOut: false });
    this.#texts = [...this.#unseen.keys()];
    if (!before) return;
    this.shown.push(...before.shown);
    for (const [at, node] of this.#texts.entries()) {
      const earlier = before.#unseen.get(before.#texts[at]!);
      if (earlier) this.#unseen.set(node, earlier);
      else this.#unseen.delete(node);
    }
  }
  readonly #texts: Text[];
  /** Strike off what shows in `area`; true when any text does. */
  see(area: Box): boolean {
    let any = false;
    for (const [node, unseen] of this.#unseen) {
      const boxes = node.isConnected ? endsOf(node) : [];
      // Text without a box is hidden by the book, or not laid out yet.
      if (!boxes.length) continue;
      if (!unseen.laidOut) {
        if (!this.#meantToShow(node)) {
          this.#unseen.delete(node);
          continue;
        }
        unseen.laidOut = true;
      }
      for (const [end, box] of [boxes[0]!, boxes.at(-1)!].entries()) {
        if (!unseen.ends.has(end) || !this.#shows(node, box, area)) continue;
        unseen.ends.delete(end);
        any = true;
      }
      if (!unseen.ends.size) this.#unseen.delete(node);
    }
    return any;
  }
  #meantToShow(node: Text): boolean {
    const win = this.doc.defaultView!;
    const style = win.getComputedStyle(node.parentElement!);
    if (style.visibility !== "visible" || parseFloat(style.fontSize) < 1) return false;
    for (let at = node.parentElement; at; at = at.parentElement)
      if (win.getComputedStyle(at).opacity === "0") return false;
    return true;
  }
  #shows(node: Text, box: Box, area: Box): boolean {
    let x = (box.left + box.right) / 2;
    let y = (box.top + box.bottom) / 2;
    const parent = node.parentElement!;
    const win = this.doc.defaultView!;
    // A table too wide for the page is pushed along by the reader: sideways,
    // or up and down where the lines of the book run that way.
    for (let at: Element | null = parent; at && at !== this.doc.body; at = at.parentElement) {
      const { overflowX, overflowY, writingMode } = win.getComputedStyle(at);
      const down = writingMode.startsWith("vertical");
      const pushed = down ? at.scrollHeight > at.clientHeight : at.scrollWidth > at.clientWidth;
      if (!pushed || !/auto|scroll/.test(down ? overflowY : overflowX)) continue;
      const scroller = at.getBoundingClientRect();
      if (down ? y >= scroller.top && y <= scroller.bottom : x >= scroller.left && x <= scroller.right) continue;
      if (down ? x < scroller.left || x > scroller.right : y < scroller.top || y > scroller.bottom) return false;
      if (down) y = Math.min(Math.max(y, scroller.top), scroller.bottom);
      else x = Math.min(Math.max(x, scroller.left), scroller.right);
      return x >= area.left && x <= area.right && y >= area.top && y <= area.bottom;
    }
    if (x < area.left || x > area.right || y < area.top || y > area.bottom) return false;
    // What a box of the book's clips away is not what a press there reaches.
    // The paragraph's own `::first-letter` answers for a letter set large at its start.
    let block = parent;
    while (block !== this.doc.body && win.getComputedStyle(block).display === "inline") block = block.parentElement!;
    // Text that runs out of its box is found by its place, not by the box.
    if (this.doc.caretRangeFromPoint?.(x, y)?.startContainer === node) return true;
    return this.doc
      .elementsFromPoint(x, y)
      .some((element) => element === parent || element === block || parent.contains(element));
  }
  /** Whether any of its text shows, seen before or not: the middle of a paragraph is no blank page. */
  showsText(area: Box): boolean {
    const range = this.doc.createRange();
    const walker = this.doc.createTreeWalker(this.doc.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!/\S/.test((node as Text).data)) continue;
      range.selectNodeContents(node);
      if ([...range.getClientRects()].some((box) => !empty(overlap(box, area)))) return true;
    }
    return false;
  }
  /** What was laid out and shown on no page, and where it lies. */
  get missed(): string[] {
    return [...this.#unseen]
      .filter(([, { laidOut }]) => laidOut)
      .map(([node, { ends }]) => {
        const words = `“${node.data.trim().replace(/\s+/g, " ").slice(0, 40)}”`;
        const at = (node.isConnected && this.doc.defaultView ? endsOf(node) : []).map(
          ({ left, top }) => `${Math.round(left)},${Math.round(top)}`,
        );
        return `${words} ${[...ends].map((end) => (end ? "end" : "start")).join(" and ")}${at.length ? ` (${at.join(" to ")})` : ""}`;
      });
  }
}

/** Whether a document has anything to show: one without is not missed, and its blank page is its own. */
function hasContent(doc: Document): boolean {
  if (!doc.body) return false;
  if (doc.body.querySelector(SHOWN)) return true;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (/\S/.test((node as Text).data) && !node.parentElement?.closest(UNSEEN_TEXT)) return true;
  return false;
}

export async function walkBook(view: View, options: WalkOptions = {}): Promise<Walk> {
  const { turnMs = 8000, budgetMs = Infinity, blankRun = 3, back = true, text = true, words = [], most = 12 } = options;
  const book = view.book;
  const renderer = view.renderer;
  if (!book || !renderer || !("setChapterStarts" in renderer)) throw new Error("No reflowable book is open");
  const walk: Walk = { pages: 0, pagesBack: 0, sections: [], problems: [], unfinished: false };
  const deadline = performance.now() + budgetMs;
  const report = (kind: WalkProblem["kind"], index: number, message: string) =>
    walk.problems.push({ kind, index, message });

  /** Which end of the book the last turn ran into. */
  const told: { edge: -1 | 1 | null } = { edge: null };
  const onEdge = (event: Event) => {
    told.edge = (event as CustomEvent<{ dir: -1 | 1 }>).detail.dir;
  };
  renderer.addEventListener("edge", onEdge);

  /** Which page stands on the screen: its section, and where that section's frame lies behind the page. */
  const place = () => {
    const page = renderer.readingArea;
    const contents = renderer.getContents().flatMap(({ doc, index }) => {
      const frame = doc.defaultView?.frameElement as HTMLElement | null | undefined;
      // Kept hidden until its fonts are here, it shows nothing yet.
      return frame && frame.style.visibility !== "hidden" ? [{ doc, index, frame, area: shownArea(frame, page) }] : [];
    });
    const shown = contents.filter(({ area }) => !empty(area));
    const inOrder = shown.toSorted((a, b) => a.index - b.index);
    const first = inOrder[0] ?? contents[0];
    const at = first?.frame.getBoundingClientRect();
    return {
      shown,
      index: first?.index ?? -1,
      key: first
        ? `${first.index}:${Math.round(at!.left - page.left)}:${Math.round(at!.top - page.top)}>${inOrder.at(-1)?.index ?? "-"}`
        : "nothing",
    };
  };

  const sections = new Map<number, Section>();
  const sought = new Set(words);
  let blank = 0;
  const look = async () => {
    await frames(1);
    const { shown, index } = place();
    let any = false;
    for (const { doc, index: of, area } of shown) {
      let section = sections.get(of);
      if (section?.doc !== doc) {
        sections.set(of, (section = new Section(doc, of, section)));
        const said = sought.size ? (doc.body.textContent ?? "") : "";
        for (const word of sought) if (said.includes(word)) sought.delete(word);
      }
      section.shown.push(area);
      if (text && section.see(area)) any = true;
      any ||= [...doc.querySelectorAll(SHOWN)].some((element) =>
        [...element.getClientRects()].some((box) => !empty(overlap(box, area))),
      );
      if (walk.sections.at(-1) !== of) walk.sections.push(of);
    }
    any ||= shown.some(({ index, area }) => sections.get(index)!.showsText(area));
    any ||= shown.every(({ doc }) => !hasContent(doc));
    // Scrolled screens overlap, so one with nothing new on it is no sign of anything.
    blank = any || !text || renderer.scrolled ? 0 : blank + 1;
    if (blank === blankRun) report("blank", index, `${blankRun} pages in a row show nothing`);
  };

  /** Turn until the book ends; the number of pages passed. */
  const go = async (dir: -1 | 1): Promise<number> => {
    const seen = new Set<string>([place().key]);
    let pages = 1;
    for (;;) {
      if (performance.now() > deadline) {
        walk.unfinished = true;
        return pages;
      }
      if (walk.problems.length >= most) return pages;
      const before = place();
      told.edge = null;
      let failure: unknown;
      try {
        await within(dir === 1 ? view.next() : view.prev(), turnMs);
      } catch (error) {
        failure = error;
      }
      const after = place();
      const way = dir === 1 ? "next" : "previous";
      if (failure instanceof TimedOut) {
        report("hung", before.index, `The turn to the ${way} page never ended`);
        return pages;
      }
      if (failure) {
        report(
          "failed",
          before.index,
          `The turn to the ${way} page failed: ${failure instanceof Error ? failure.message : JSON.stringify(failure)}`,
        );
        if (after.key === before.key) return pages;
      }
      if (told.edge === dir) return pages;
      if (after.key === before.key) {
        report(
          "stuck",
          before.index,
          `The turn to the ${way} page left the reader at ${before.key}, page ${renderer.page} of ${renderer.pages}`,
        );
        return pages;
      }
      if (seen.has(after.key)) {
        report("repeated", after.index, `The page at ${after.key} came twice, turning to the ${way}`);
        return pages;
      }
      seen.add(after.key);
      pages++;
      if (dir === 1) await look();
    }
  };

  try {
    await look();
    walk.pages = await go(1);
    const finished = !walk.unfinished && !walk.problems.some(({ kind }) => kind !== "blank");
    if (finished) {
      const order = book.sections.flatMap((section, index) => (section.linear === "no" ? [] : [index]));
      const start = walk.sections[0] ?? 0;
      for (const index of order)
        if (index >= start && !walk.sections.includes(index)) {
          const doc = await book.sections[index]!.createDocument?.();
          if (!doc || hasContent(doc))
            report("skipped", index, `Section ${index} (${String(book.sections[index]!.id)}) was passed over`);
        }
    }
    for (const { index, missed, shown } of finished ? sections.values() : [])
      if (missed.length) {
        const parts = shown.map((box) =>
          [box.left, box.top, box.right, box.bottom].map((value) => Math.round(value)).join(" "),
        );
        report(
          "unseen",
          index,
          `${missed.length} texts of section ${index} (${String(book.sections[index]!.id)}) stand on no page: ${missed
            .slice(0, 3)
            .join(", ")}. Its pages: ${parts.slice(0, 12).join(" | ")}`,
        );
      }
    if (finished && sought.size)
      report("lost", -1, `No chapter that came by holds ${[...sought].slice(0, 6).join(", ")} (${sought.size} words)`);
    if (back && finished) walk.pagesBack = await go(-1);
  } finally {
    renderer.removeEventListener("edge", onEdge);
  }
  return walk;
}
