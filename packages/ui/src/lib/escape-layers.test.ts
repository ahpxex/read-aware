import { afterAll, beforeAll, expect, test } from "bun:test";
import { pushEscapeLayer } from "./escape-layers";

// The stack listens on the document; an EventTarget stands in for it.
const fakeDocument = new EventTarget();
const saved = Object.getOwnPropertyDescriptor(globalThis, "document");
beforeAll(() => {
  Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: fakeDocument });
});
afterAll(() => {
  if (saved) Object.defineProperty(globalThis, "document", saved);
  else Reflect.deleteProperty(globalThis, "document");
});

function press(key: string, init: { handled?: boolean; composing?: boolean } = {}): Event {
  const event = Object.assign(new Event("keydown", { cancelable: true }), { key, isComposing: !!init.composing });
  if (init.handled) event.preventDefault();
  fakeDocument.dispatchEvent(event);
  return event;
}

test("Escape closes the layer opened last, one per press", () => {
  const closed: string[] = [];
  const removeSettings = pushEscapeLayer(() => closed.push("settings"));
  const removeDialog = pushEscapeLayer(() => closed.push("dialog"));
  const removeList = pushEscapeLayer(() => closed.push("list"));

  expect(press("Escape").defaultPrevented).toBe(true);
  expect(closed).toEqual(["list"]);
  removeList();
  press("Escape");
  removeDialog();
  press("Escape");
  removeSettings();
  expect(closed).toEqual(["list", "dialog", "settings"]);

  // Nothing open: the key is left to the page.
  expect(press("Escape").defaultPrevented).toBe(false);
  expect(closed).toHaveLength(3);
});

test("a layer removed out of order leaves the others in place", () => {
  const closed: string[] = [];
  const removeFirst = pushEscapeLayer(() => closed.push("first"));
  const removeSecond = pushEscapeLayer(() => closed.push("second"));
  removeFirst();
  press("Escape");
  expect(closed).toEqual(["second"]);
  removeSecond();
});

test("an Escape something else handled, an IME's Escape and other keys close nothing", () => {
  const closed: string[] = [];
  const remove = pushEscapeLayer(() => closed.push("dialog"));
  press("Escape", { handled: true });
  expect(press("Escape", { composing: true }).defaultPrevented).toBe(false);
  expect(press("Enter").defaultPrevented).toBe(false);
  expect(closed).toEqual([]);
  remove();
});
