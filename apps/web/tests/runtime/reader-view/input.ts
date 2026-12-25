/**
 * A user's hands on the reader: a mouse, a finger and a keyboard, produced by
 * Chrome itself (`scripts/chrome-input.ts`). Points are in this page's
 * coordinates, as the frame sits at the top left of the test page; an element
 * inside a book is found where the page shows it, through the frames it is in.
 */
import type { InputCommand, InputRequest } from "../../../scripts/chrome-input";
import { assert } from "./checks";

type Point = { x: number; y: number };
type Input = Window & {
  __chromeInput?: (request: string) => void;
  __chromeInputDone?: (id: number, failure: string | null) => void;
};

let asked = 0;
const waiting = new Map<number, { resolve(): void; reject(error: Error): void }>();

function send(commands: InputCommand[]): Promise<void> {
  const host = window as Input;
  if (!host.__chromeInput)
    throw new Error("These tests need Chrome to produce their input: run them with `bun run test:runtime`");
  host.__chromeInputDone ??= (id, failure) => {
    const request = waiting.get(id);
    waiting.delete(id);
    if (failure === null) request?.resolve();
    else request?.reject(new Error(`Chrome refused the input: ${failure}`));
  };
  const id = ++asked;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    host.__chromeInput!(JSON.stringify({ id, commands } satisfies InputRequest));
  });
}

/** Has Chrome free everything nothing refers to any more. */
export const collectGarbage = () => send([{ method: "HeapProfiler.collectGarbage", params: {} }]);

/** Where a point of a book document is on this page: its frames' offsets and scales applied. */
function toPage(point: Point, doc: Document): Point {
  let { x, y } = point;
  let view = doc.defaultView;
  while (view && view !== window) {
    const frame = view.frameElement;
    assert(frame, "The document is not on this page");
    const rect = frame.getBoundingClientRect();
    const { offsetWidth, offsetHeight } = frame as HTMLElement;
    x = rect.left + x * (offsetWidth ? rect.width / offsetWidth : 1);
    y = rect.top + y * (offsetHeight ? rect.height / offsetHeight : 1);
    view = frame.ownerDocument.defaultView;
  }
  return { x, y };
}

function visible(point: Point, what: string): Point {
  assert(
    point.x >= 0 && point.y >= 0 && point.x < window.innerWidth && point.y < window.innerHeight,
    `${what} is not in view (at ${Math.round(point.x)}, ${Math.round(point.y)})`,
  );
  return point;
}

/** The middle of an element, on this page. */
export function middleOf(element: Element): Point {
  const rect = element.getClientRects()[0];
  assert(rect && rect.width > 0, `#${element.id || element.tagName} has no box`);
  return visible(
    toPage({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }, element.ownerDocument),
    `#${element.id || element.tagName}`,
  );
}

/** The range of `text` inside a book element. */
export function rangeOf(element: Element, text: string): Range {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const start = node.nodeValue?.indexOf(text) ?? -1;
    if (start < 0) continue;
    const range = element.ownerDocument.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + text.length);
    return range;
  }
  throw new Error(`"${text}" is not in #${element.id}`);
}

/** Where the words `text` of a book element are, on this page. */
export function pointsOf(element: Element, text: string): { start: Point; middle: Point; end: Point } {
  const rects = Array.from(rangeOf(element, text).getClientRects()).filter((rect) => rect.width > 0);
  const first = rects[0];
  const last = rects.at(-1);
  assert(first && last, `"${text}" has no box`);
  const at = (x: number, rect: DOMRect) =>
    visible(toPage({ x, y: rect.top + rect.height / 2 }, element.ownerDocument), `"${text}"`);
  return {
    start: at(first.left + 0.5, first),
    middle: at(first.left + first.width / 2, first),
    end: at(last.right - 0.5, last),
  };
}

/** Whether an element of the book is on the page being shown. */
export function onScreen(element: Element): boolean {
  const rect = element.getClientRects()[0];
  if (!rect) return false;
  const { x, y } = toPage({ x: rect.left + 1, y: rect.top + 1 }, element.ownerDocument);
  return x >= 0 && y >= 0 && x < window.innerWidth && y < window.innerHeight;
}

const pointOf = (target: Point | Element): Point =>
  "x" in target && !("nodeType" in target) ? target : middleOf(target as Element);

const mouseEvent = (type: string, point: Point, params: Record<string, unknown> = {}): InputCommand => ({
  method: "Input.dispatchMouseEvent",
  params: { type, ...point, ...params },
});

export const mouse = {
  move: (target: Point | Element) => send([mouseEvent("mouseMoved", pointOf(target))]),
  /** `count` 2 is a double click: the second press reports the first. */
  async click(target: Point | Element, { count = 1 }: { count?: number } = {}): Promise<void> {
    const point = pointOf(target);
    const commands = [mouseEvent("mouseMoved", point)];
    for (let clickCount = 1; clickCount <= count; clickCount++)
      commands.push(
        mouseEvent("mousePressed", point, { button: "left", buttons: 1, clickCount }),
        mouseEvent("mouseReleased", point, { button: "left", clickCount }),
      );
    await send(commands);
  },
  /** Pressed and held in place for `ms`. */
  async press(target: Point | Element, ms: number): Promise<void> {
    const point = pointOf(target);
    await send([
      mouseEvent("mouseMoved", point),
      { ...mouseEvent("mousePressed", point, { button: "left", buttons: 1, clickCount: 1 }), waitMs: ms },
      mouseEvent("mouseReleased", point, { button: "left", clickCount: 1 }),
    ]);
  },
  /** Press at `from`, move to `to`, let go: selects text, or drags what is under it. */
  async drag(from: Point | Element, to: Point | Element): Promise<void> {
    const [start, end] = [pointOf(from), pointOf(to)];
    await send([
      mouseEvent("mouseMoved", start),
      mouseEvent("mousePressed", start, { button: "left", buttons: 1, clickCount: 1 }),
      ...[0.3, 0.6, 1].map((part) =>
        mouseEvent(
          "mouseMoved",
          { x: start.x + (end.x - start.x) * part, y: start.y + (end.y - start.y) * part },
          { button: "left", buttons: 1 },
        ),
      ),
      mouseEvent("mouseReleased", end, { button: "left", clickCount: 1 }),
    ]);
  },
  /** One wheel notch, or one event of a trackpad's stream; `ctrl` makes it a pinch. */
  wheel: (target: Point | Element, delta: { x?: number; y?: number; ctrl?: boolean }) =>
    send([
      mouseEvent("mouseWheel", pointOf(target), {
        deltaX: delta.x ?? 0,
        deltaY: delta.y ?? 0,
        modifiers: delta.ctrl ? MODIFIERS.ctrl : 0,
      }),
    ]),
};

const touchEvent = (type: string, points: Point[], waitMs?: number): InputCommand => ({
  method: "Input.dispatchTouchEvent",
  params: { type, touchPoints: points.map((point, id) => ({ ...point, id })) },
  waitMs,
});

/** Whether a finger was left on the page (`hold`), for the next test's sake. */
let held = false;

export const finger = {
  async tap(target: Point | Element): Promise<void> {
    await send([touchEvent("touchStart", [pointOf(target)]), touchEvent("touchEnd", [])]);
  },
  /** Put down and held in place for `ms`; it stays down until `lift`. */
  async hold(target: Point | Element, ms: number): Promise<void> {
    held = true;
    await send([touchEvent("touchStart", [pointOf(target)], ms)]);
  },
  /** The held finger moved over each point in turn. */
  slide: (over: Array<Point | Element>) => send(over.map((point) => touchEvent("touchMove", [pointOf(point)], 30))),
  /** Take the held finger off, if one is. */
  async lift(): Promise<void> {
    if (!held) return;
    held = false;
    await send([touchEvent("touchEnd", [])]);
  },
  async swipe(from: Point, to: Point, { steps = 6, stepMs = 12 } = {}): Promise<void> {
    await send([
      touchEvent("touchStart", [from]),
      ...Array.from({ length: steps }, (_, index) => {
        const part = (index + 1) / steps;
        return touchEvent(
          "touchMove",
          [{ x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part }],
          stepMs,
        );
      }),
      touchEvent("touchEnd", []),
    ]);
  },
  /** Two fingers around `center`, `from` pixels apart, moved `to` pixels apart. */
  async pinch(center: Point, from: number, to: number, steps = 6): Promise<void> {
    const around = (apart: number) => [
      { x: center.x - apart / 2, y: center.y },
      { x: center.x + apart / 2, y: center.y },
    ];
    await send([
      touchEvent("touchStart", around(from)),
      ...Array.from({ length: steps }, (_, index) =>
        touchEvent("touchMove", around(from + ((to - from) * (index + 1)) / steps), 12),
      ),
      touchEvent("touchEnd", []),
    ]);
  },
};

const MODIFIERS = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const;
type Modifier = keyof typeof MODIFIERS;

/** Virtual key codes and `code`s of the keys the tests press; a letter needs none of its own. */
const KEYS: Record<string, { code: string; vk: number; text?: string }> = {
  ArrowLeft: { code: "ArrowLeft", vk: 37 },
  ArrowUp: { code: "ArrowUp", vk: 38 },
  ArrowRight: { code: "ArrowRight", vk: 39 },
  ArrowDown: { code: "ArrowDown", vk: 40 },
  PageUp: { code: "PageUp", vk: 33 },
  PageDown: { code: "PageDown", vk: 34 },
  Escape: { code: "Escape", vk: 27 },
  Enter: { code: "Enter", vk: 13, text: "\r" },
  " ": { code: "Space", vk: 32, text: " " },
  "[": { code: "BracketLeft", vk: 219, text: "[" },
  "]": { code: "BracketRight", vk: 221, text: "]" },
  "=": { code: "Equal", vk: 187, text: "=" },
  "-": { code: "Minus", vk: 189, text: "-" },
  "0": { code: "Digit0", vk: 48, text: "0" },
};

const isMac = /Mac/.test(navigator.platform);

export const keys = {
  /** Pressed where the keyboard focus is. `mod` is Command on a Mac, Control elsewhere. */
  async press(key: string, ...held: Array<Modifier | "mod">): Promise<void> {
    const known = KEYS[key] ?? { code: `Key${key.toUpperCase()}`, vk: key.toUpperCase().charCodeAt(0), text: key };
    const modifiers = held.reduce(
      (bits, name) => bits | MODIFIERS[name === "mod" ? (isMac ? "meta" : "ctrl") : name],
      0,
    );
    const params = { key, code: known.code, windowsVirtualKeyCode: known.vk, modifiers };
    // A chord types nothing: only a bare key carries its text.
    const text = modifiers === 0 ? known.text : undefined;
    await send([
      { method: "Input.dispatchKeyEvent", params: { type: text ? "keyDown" : "rawKeyDown", ...params, text } },
      { method: "Input.dispatchKeyEvent", params: { type: "keyUp", ...params } },
    ]);
  },
  type: (text: string) => send([{ method: "Input.insertText", params: { text } }]),
};
