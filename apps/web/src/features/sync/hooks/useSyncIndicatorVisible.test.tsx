import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { SYNC_INDICATOR_MIN_VISIBLE_MS, SYNC_INDICATOR_SHOW_DELAY_MS } from "../lib/sync-indicator-visibility";
import { useSyncIndicatorVisible } from "./useSyncIndicatorVisible";

let dom: JSDOM;
let root: Root;
let saved: Array<readonly [string, PropertyDescriptor | undefined]>;
let seen: boolean[];

function Harness({ syncing }: { syncing: boolean }) {
  seen.push(useSyncIndicatorVisible(syncing));
  return null;
}

const render = (syncing: boolean) =>
  act(async () => {
    root.render(<Harness syncing={syncing} />);
  });
const advance = (ms: number) =>
  act(async () => {
    jest.advanceTimersByTime(ms);
  });
const visible = () => seen.at(-1);

beforeEach(() => {
  jest.useFakeTimers();
  dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
  const values = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  saved = Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  seen = [];
  root = createRoot(dom.window.document.getElementById("root")!);
});

afterEach(async () => {
  await act(async () => root.unmount());
  dom.window.close();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  jest.useRealTimers();
});

test("a quick cycle never reaches the screen", async () => {
  await render(false);
  await render(true);
  await advance(SYNC_INDICATOR_SHOW_DELAY_MS - 100);
  await render(false);
  await advance(10_000);
  expect(seen.every((shown) => !shown)).toBe(true);
});

test("a long cycle appears after the delay, outlives a prompt end, then goes", async () => {
  await render(true);
  await advance(SYNC_INDICATOR_SHOW_DELAY_MS - 1);
  expect(visible()).toBe(false);
  await advance(1);
  expect(visible()).toBe(true);

  await render(false);
  await advance(SYNC_INDICATOR_MIN_VISIBLE_MS - 1);
  expect(visible()).toBe(true);
  await advance(1);
  expect(visible()).toBe(false);
});

test("a cycle that starts while the chip lingers keeps it up until that cycle ends", async () => {
  await render(true);
  await advance(SYNC_INDICATOR_SHOW_DELAY_MS);
  await render(false);
  await advance(200);
  await render(true);
  await advance(SYNC_INDICATOR_MIN_VISIBLE_MS * 3);
  expect(visible()).toBe(true);
  await render(false);
  expect(visible()).toBe(false);
});
