import { afterEach, beforeEach, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { ownsKeys } from "./use-annotation-keys";

let dom: JSDOM;
let saved: (readonly [string, PropertyDescriptor | undefined])[];
beforeEach(() => {
  dom = new JSDOM("<!doctype html><body></body>");
  const globals = { HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement };
  saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
});
afterEach(() => {
  for (const [key, descriptor] of saved)
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  dom.window.close();
});

function element(html: string): Element {
  const template = dom.window.document.createElement("template");
  template.innerHTML = html;
  return template.content.firstElementChild!;
}

test("letter keys belong to text fields and open listboxes, not to controls a click left focused", () => {
  // A clicked checkbox or a closed select swallowed every annotation shortcut
  // until focus moved on (ce678614).
  for (const html of [
    '<input type="checkbox">',
    '<input type="radio">',
    "<button>Pass</button>",
    '<input type="range">',
    '<button role="combobox" aria-expanded="false">Model</button>',
    '<div role="combobox">Filter</div>',
    "<div>Trace</div>",
  ])
    expect([html, ownsKeys(element(html))]).toEqual([html, false]);

  for (const html of [
    "<input>",
    '<input type="search">',
    "<textarea></textarea>",
    "<select><option>A</option></select>",
    '<input role="combobox" aria-expanded="true">',
    '<div role="combobox" aria-expanded="true">Filter</div>',
  ])
    expect([html, ownsKeys(element(html))]).toEqual([html, true]);

  expect(ownsKeys(null)).toBe(false);
  expect(ownsKeys(dom.window.document)).toBe(false);
});
