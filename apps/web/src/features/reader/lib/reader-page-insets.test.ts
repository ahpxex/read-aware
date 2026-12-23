import { expect, test } from "bun:test";
import { readerPageInsets, type ReaderPageInsetsInput } from "./reader-page-insets";

const insets = (input: Partial<ReaderPageInsetsInput> = {}) =>
  readerPageInsets({ strips: { top: false, bottom: false }, reflowsInPages: true, floatingTopBar: false, ...input });

// A turned phone's notch or navigation bar, clear of the text in every mode.
const sides = { right: "var(--ra-safe-right)", left: "var(--ra-safe-left)" };

test("a page that reflows keeps the shown status bar's room, whether or not the bar shows", () => {
  expect(insets().top).toBe("var(--ra-safe-top-full)");
  expect(insets({ strips: { top: true, bottom: false } }).top).toBe("calc(var(--ra-safe-top-full) + 24px)");
});

test("a page under a floating top bar starts below it, or below its strip when that reaches further", () => {
  expect(insets({ floatingTopBar: true, strips: { top: true, bottom: true } })).toEqual({
    top: "max(calc(var(--ra-safe-top-full) + 24px), var(--ra-reader-bar-height-full))",
    bottom: "calc(var(--ra-safe-bottom) + 24px)",
    ...sides,
  });
});

test("scrolled text and fixed pages take the room as it is, and pass under the bar", () => {
  expect(insets({ reflowsInPages: false, floatingTopBar: true })).toEqual({
    top: "var(--ra-safe-top)",
    bottom: "var(--ra-safe-bottom)",
    ...sides,
  });
});
