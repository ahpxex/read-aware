import { afterEach, beforeEach, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { keepFocusedFieldInView } from "./keyboard-room";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15";

let dom: JSDOM;
let restore: () => void;
let revealed: string[];
/** Reports a new size of what scrolls, to whoever watches it. */
let settle: () => void;

beforeEach(() => {
  dom = new JSDOM('<div id="page" style="overflow-y: auto"><input id="field"><button id="button">Go</button></div>', {
    url: "http://localhost",
  });
  revealed = [];
  dom.window.Element.prototype.scrollIntoView = function (this: Element) {
    revealed.push(this.id);
  };
  const watching = new Map<object, () => void>();
  settle = () => {
    for (const report of watching.values()) report();
  };
  class Observer {
    constructor(private readonly report: () => void) {}
    observe(element: Element) {
      expect(element.id).toBe("page");
      watching.set(this, this.report);
    }
    disconnect() {
      watching.delete(this);
    }
  }
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    ResizeObserver: Observer,
  };
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  restore = () => {
    for (const [key, descriptor] of saved)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    dom.window.close();
  };
});
afterEach(() => restore());

const on = (userAgent: string) =>
  Object.defineProperty(dom.window.navigator, "userAgent", { configurable: true, value: userAgent });
/** The page takes this height, as the keyboard comes or goes. */
function resize(height: number) {
  Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: height });
  dom.window.dispatchEvent(new dom.window.Event("resize"));
}
/** Puts the caret in an element that lies between two heights of the page. */
function focus(id: string, top: number, bottom: number) {
  const element = dom.window.document.getElementById(id)!;
  element.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
  element.focus();
}

test("a field the keyboard would leave below the page comes back into view", () => {
  on(IPHONE);
  resize(874);
  keepFocusedFieldInView();
  focus("field", 830, 870);
  resize(529);
  settle();
  expect(revealed).toEqual(["field"]);
  // A keyboard that grows covers it again.
  resize(480);
  settle();
  expect(revealed).toEqual(["field", "field"]);
  // Done with: what scrolls may change without it.
  dom.window.document.getElementById("field")!.blur();
  settle();
  expect(revealed).toEqual(["field", "field"]);
});

test("what is in view already, and what takes no typing, stays where it is", () => {
  on(IPHONE);
  resize(874);
  keepFocusedFieldInView();
  focus("field", 300, 340);
  resize(529);
  settle();
  // The keyboard goes: the page is longer, and nothing has to move.
  focus("field", 900, 940);
  resize(874);
  settle();
  focus("button", 830, 870);
  resize(529);
  settle();
  expect(revealed).toEqual([]);
});

test("a desktop window made shorter scrolls nothing", () => {
  on(MAC);
  resize(874);
  keepFocusedFieldInView();
  focus("field", 830, 870);
  resize(529);
  settle();
  expect(revealed).toEqual([]);
});
