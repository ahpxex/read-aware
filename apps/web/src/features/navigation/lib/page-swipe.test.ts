import { expect, test } from "bun:test";
import { pageBeside, swipeStands } from "./page-swipe";

const pages = ["shelf", "agent", "annotations"];

test("a finger moving left brings in the next page, one moving right the page before", () => {
  expect(pageBeside(pages, "agent", -1)).toBe("annotations");
  expect(pageBeside(pages, "agent", 1)).toBe("shelf");
});

test("there is nothing past either end, nor beside a page the navigation does not hold", () => {
  expect(pageBeside(pages, "shelf", 1)).toBeUndefined();
  expect(pageBeside(pages, "annotations", -1)).toBeUndefined();
  expect(pageBeside(pages, "stats", -1)).toBeUndefined();
  expect(pageBeside(pages, "stats", 1)).toBeUndefined();
});

test("a swipe ends once another way leads to a page", () => {
  const swipe = { from: "shelf", to: "agent", side: 1, committed: false } as const;
  expect(swipeStands<string>(swipe, "shelf")).toBe(true);
  expect(swipeStands<string>(swipe, "annotations")).toBe(false);
  expect(swipeStands<string>({ ...swipe, committed: true }, "agent")).toBe(true);
  expect(swipeStands<string>({ ...swipe, committed: true }, "shelf")).toBe(false);
});
