import { expect, test } from "bun:test";
import {
  bookmarkLocation,
  bookmarkTargetFrom,
  isBookmarkKind,
  normalizeBookmarkName,
  normalizeBookmarkTarget,
} from "./bookmarks";

test("names are trimmed, single-line and bounded", () => {
  expect(normalizeBookmarkName("  a\n  b ")).toBe("a b");
  expect(normalizeBookmarkName(" ")).toBeNull();
  expect(normalizeBookmarkName("x".repeat(120))).toBe("x".repeat(120));
  expect(normalizeBookmarkName("x".repeat(121))).toBeNull();
  expect(normalizeBookmarkName(3)).toBeNull();
});

test("targets hold exactly one locator, and a selection holds a CFI", () => {
  expect(normalizeBookmarkTarget({ contentVersion: "v", href: "a.xhtml", bookId: "b" }, "location")).toEqual({
    contentVersion: "v",
    href: "a.xhtml",
  });
  expect(normalizeBookmarkTarget({ contentVersion: "v", href: "a", cfi: "epubcfi(/6)" }, "location")).toBeNull();
  expect(normalizeBookmarkTarget({ contentVersion: "v", fraction: 2 }, "location")).toBeNull();
  expect(normalizeBookmarkTarget({ contentVersion: "v", href: "a" }, "selection")).toBeNull();
  expect(normalizeBookmarkTarget({ href: "a" }, "location")).toBeNull();
  expect(
    normalizeBookmarkTarget({ contentVersion: "v", cfi: "epubcfi(/6)", textQuote: { exact: "" } }, "selection"),
  ).toBeNull();
});

test("a session location keeps its most precise locator", () => {
  const location = { bookId: "b", contentVersion: "v", cfi: "epubcfi(/6/2)", href: "a.xhtml", fraction: 0.3 };
  const target = bookmarkTargetFrom(location, "location");
  expect(target).toEqual({ contentVersion: "v", cfi: "epubcfi(/6/2)" });
  expect(bookmarkTargetFrom({ bookId: "b", contentVersion: "v", fraction: 0.3 }, "location")).toEqual({
    contentVersion: "v",
    fraction: 0.3,
  });
  expect(() => bookmarkTargetFrom({ bookId: "b", contentVersion: "v", href: "a" }, "selection")).toThrow();
  expect(bookmarkLocation({ bookId: "b", target })).toEqual({ bookId: "b", contentVersion: "v", cfi: "epubcfi(/6/2)" });
});

test("a target's fraction, locator and quote are taken up to their limits", () => {
  const at = (patch: object) => normalizeBookmarkTarget({ contentVersion: "v", ...patch }, "location");
  for (const fraction of [0, 0.5, 1]) expect(at({ fraction })).toEqual({ contentVersion: "v", fraction });
  for (const fraction of [-0.01, 1.01, Number.NaN, "0.5"]) expect(at({ fraction })).toBeNull();

  expect(at({ href: "x".repeat(8192) })).not.toBeNull();
  for (const href of ["", " ", "x".repeat(8193), 1]) expect(at({ href })).toBeNull();
  expect(at({ fraction: 0, contentVersion: "v".repeat(1024) })).not.toBeNull();
  for (const contentVersion of ["", "v".repeat(1025)]) expect(at({ fraction: 0, contentVersion })).toBeNull();
  for (const junk of [null, [], "x"]) expect(normalizeBookmarkTarget(junk, "location")).toBeNull();
  expect(at({})).toBeNull();

  const quoted = (textQuote: unknown) => at({ href: "a", textQuote });
  expect(quoted({ exact: "x".repeat(12000) })).not.toBeNull();
  expect(quoted({ exact: "x".repeat(12001) })).toBeNull();
  for (const side of ["prefix", "suffix"]) {
    expect(quoted({ exact: "x", [side]: "" })?.textQuote).toEqual({ exact: "x", [side]: "" });
    expect(quoted({ exact: "x", [side]: "x".repeat(2000) })).not.toBeNull();
    expect(quoted({ exact: "x", [side]: "x".repeat(2001) })).toBeNull();
    expect(quoted({ exact: "x", [side]: 1 })).toBeNull();
  }
  expect(quoted("x")).toBeNull();
});

test("a location without a CFI keeps its section, and the quote goes with the place", () => {
  const textQuote = { exact: "It was the best of times" };
  expect(
    bookmarkTargetFrom({ bookId: "b", contentVersion: "v", href: "a.xhtml", fraction: 0.3, textQuote }, "location"),
  ).toEqual({ contentVersion: "v", href: "a.xhtml", textQuote });
});

test("a bookmark is a place or a passage", () => {
  expect(["location", "selection", "highlight", null].map(isBookmarkKind)).toEqual([true, true, false, false]);
});
