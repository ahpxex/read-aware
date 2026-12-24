import { afterEach, beforeEach, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { isScreenKeyboardOpen, subscribeScreenKeyboard, watchScreenKeyboard } from "./screen-keyboard";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15";

let dom: JSDOM;
let restore: () => void;
let stop: () => void;

beforeEach(() => {
  dom = new JSDOM('<input id="field"><button id="button">Go</button>', { url: "http://localhost" });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator };
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  stop = () => {};
  restore = () => {
    stop();
    for (const [key, descriptor] of saved)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    dom.window.close();
  };
});
afterEach(() => restore());

function start(userAgent: string) {
  Object.defineProperty(dom.window.navigator, "userAgent", { configurable: true, value: userAgent });
  resize(402, 874);
  stop = watchScreenKeyboard();
}
function resize(width: number, height: number) {
  Object.defineProperty(dom.window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: height });
  dom.window.dispatchEvent(new dom.window.Event("resize"));
}
const element = (id: string) => dom.window.document.getElementById(id)!;

test("the keyboard is up while the page is short for it, and is told of once each way", () => {
  start(IPHONE);
  const told: boolean[] = [];
  const unsubscribe = subscribeScreenKeyboard(() => told.push(isScreenKeyboardOpen()));
  element("field").focus();
  expect(isScreenKeyboardOpen()).toBe(false);
  resize(402, 529);
  // A row of candidates makes it taller.
  resize(402, 480);
  expect(isScreenKeyboardOpen()).toBe(true);
  // Put away with the caret still in the field, as Android's Back does.
  resize(402, 874);
  expect(isScreenKeyboardOpen()).toBe(false);
  expect(told).toEqual([true, false]);
  unsubscribe();
});

test("a page made shorter with nothing to type in is a smaller window", () => {
  start(IPHONE);
  element("button").focus();
  resize(402, 430);
  expect(isScreenKeyboardOpen()).toBe(false);
  // From then on the keyboard is told by that height.
  element("field").focus();
  resize(402, 380);
  expect(isScreenKeyboardOpen()).toBe(false);
  resize(402, 200);
  expect(isScreenKeyboardOpen()).toBe(true);
});

test("a turned phone is measured by its own height", () => {
  start(IPHONE);
  resize(874, 402);
  element("field").focus();
  resize(874, 380);
  expect(isScreenKeyboardOpen()).toBe(false);
  resize(874, 200);
  expect(isScreenKeyboardOpen()).toBe(true);
});

test("a computer's window has no keyboard on it, however short", () => {
  start(MAC);
  element("field").focus();
  resize(402, 300);
  expect(isScreenKeyboardOpen()).toBe(false);
});
