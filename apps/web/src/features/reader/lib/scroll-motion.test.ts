import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { FoliateView } from "./foliate-engine";
import { createScrollMotion, SCROLL_REST_MS } from "./scroll-motion";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

/** An open book, as far as its scrolling goes. */
function book() {
  const renderer = new EventTarget();
  return {
    view: { renderer } as unknown as FoliateView,
    scroll: () => renderer.dispatchEvent(new Event("scroll-move")),
  };
}

function watched() {
  const motion = createScrollMotion();
  const told: boolean[] = [];
  motion.subscribe(() => told.push(motion.current()));
  return { motion, told };
}

test("one scroll is one motion, over once the text has stood for a while", () => {
  const { motion, told } = watched();
  const { view, scroll } = book();
  motion.attach(view);
  expect(motion.current()).toBe(false);
  for (let step = 0; step < 5; step++) {
    scroll();
    jest.advanceTimersByTime(SCROLL_REST_MS - 1);
  }
  expect(told).toEqual([true]);
  jest.advanceTimersByTime(1);
  expect(told).toEqual([true, false]);
  scroll();
  expect(motion.current()).toBe(true);
});

test("a book let go of in the middle of a scroll leaves nothing moving", () => {
  const { motion, told } = watched();
  const { view, scroll } = book();
  const letGo = motion.attach(view);
  scroll();
  letGo();
  expect(motion.current()).toBe(false);
  scroll();
  jest.advanceTimersByTime(SCROLL_REST_MS * 2);
  expect(told).toEqual([true, false]);
});

test("letting go of the previous book does not stop the one opened since", () => {
  const { motion } = watched();
  const first = book();
  const second = book();
  const letGo = motion.attach(first.view);
  first.scroll();
  motion.attach(second.view);
  expect(motion.current()).toBe(false);
  second.scroll();
  letGo();
  expect(motion.current()).toBe(true);
});
