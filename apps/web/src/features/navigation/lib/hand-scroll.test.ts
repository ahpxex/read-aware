/** When a page counts as scrolled by hand: what the phone's navigation steps aside for. */
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { HAND_SCROLL_REST_MS, watchHandScroll } from "./hand-scroll";

let app: AppDom;
let page: HTMLElement;
let cover: HTMLElement;
let told: boolean[];
let stop: () => void;

beforeEach(async () => {
  app = await installAppDom();
  jest.useFakeTimers();
  const content = document.createElement("div");
  page = content.appendChild(document.createElement("div"));
  cover = page.appendChild(document.createElement("button"));
  document.body.append(content);
  sized(page, 2000);
  told = [];
  stop = watchHandScroll(content, (scrolling) => told.push(scrolling));
});
afterEach(async () => {
  stop();
  jest.useRealTimers();
  await app.cleanup();
});

function sized(element: HTMLElement, scrollHeight: number) {
  Object.defineProperty(element, "scrollHeight", { value: scrollHeight });
  Object.defineProperty(element, "clientHeight", { value: 600 });
}
/** A touch event as the browser sends it, with as many fingers left on the screen. */
const touch = (type: string, fingers: number, target: Element = cover) =>
  target.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches: { length: fingers } }));
const scroll = (target: Element = page) => target.dispatchEvent(new Event("scroll"));
const wait = (ms: number) => jest.advanceTimersByTime(ms);

test("a flick is one scroll, its momentum included, and over once the page has stood for a while", () => {
  touch("touchstart", 1);
  touch("touchmove", 1);
  scroll();
  touch("touchend", 0);
  for (let step = 0; step < 5; step++) {
    wait(HAND_SCROLL_REST_MS - 1);
    scroll();
  }
  expect(told).toEqual([true]);
  wait(HAND_SCROLL_REST_MS);
  expect(told).toEqual([true, false]);
});

test("a finger that stands still in the middle of a scroll has not let go", () => {
  touch("touchstart", 1);
  touch("touchmove", 1);
  scroll();
  wait(HAND_SCROLL_REST_MS * 5);
  expect(told).toEqual([true]);
  touch("touchend", 0);
  wait(HAND_SCROLL_REST_MS);
  expect(told).toEqual([true, false]);
});

test("a touch ends though the cover under it has left the page", () => {
  touch("touchstart", 1);
  touch("touchmove", 1);
  scroll();
  cover.remove();
  touch("touchend", 0);
  wait(HAND_SCROLL_REST_MS);
  expect(told).toEqual([true, false]);
});

test("a page that moves by itself, or after a tap, is not scrolled", () => {
  scroll();
  touch("touchstart", 1);
  touch("touchend", 0);
  scroll();
  // A swipe to the page beside scrolls nothing, and the tap after it opens a collection.
  touch("touchstart", 1);
  touch("touchmove", 1);
  touch("touchend", 0);
  touch("touchstart", 1);
  touch("touchend", 0);
  scroll();
  expect(told).toEqual([]);
});

test("a wheel and the keyboard scroll as well, a row that runs sideways does not count", () => {
  const row = page.appendChild(document.createElement("div"));
  sized(row, 600);
  row.dispatchEvent(new Event("wheel", { bubbles: true }));
  scroll(row);
  expect(told).toEqual([]);
  scroll();
  expect(told).toEqual([true]);
});

test("no longer watched, nothing is left scrolling", () => {
  page.dispatchEvent(new Event("keydown", { bubbles: true }));
  scroll();
  stop();
  expect(told).toEqual([true, false]);
  wait(HAND_SCROLL_REST_MS * 2);
  scroll();
  expect(told).toEqual([true, false]);
});
