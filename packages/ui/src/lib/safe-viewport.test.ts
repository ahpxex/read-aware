import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, type TestDom } from "../../tests/helpers/dom";
import { safeViewport } from "./safe-viewport";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
  define(dom.window, { innerWidth: 874, innerHeight: 402 });
  define(dom.document.documentElement, { clientWidth: 874 });
});
afterEach(() => dom.cleanup());

function define(target: object, values: Record<string, unknown>) {
  for (const [name, value] of Object.entries(values))
    Object.defineProperty(target, name, { configurable: true, writable: true, value });
}
function inset(insets: Record<string, number>) {
  for (const [side, px] of Object.entries(insets))
    dom.document.documentElement.style.setProperty(`--ra-safe-${side}`, `${px}px`);
}

test("without insets it is the window", () => {
  expect(safeViewport()).toEqual({ top: 0, right: 874, bottom: 402, left: 0 });
});

test("a turned phone's notch, status bar and home indicator are left out", () => {
  inset({ top: 20, right: 62, bottom: 20, left: 62 });
  expect(safeViewport()).toEqual({ top: 20, right: 812, bottom: 382, left: 62 });
});

test("a keyboard over the bottom inset takes its place instead of adding to it", () => {
  inset({ top: 20, right: 0, bottom: 34, left: 0 });
  define(dom.window, { visualViewport: { offsetTop: 0, offsetLeft: 0, width: 874, height: 180 } });
  expect(safeViewport()).toMatchObject({ top: 20, bottom: 180 });
});
