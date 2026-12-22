/** What stored book text is trusted to be: a navigation as deep as books go, and no deeper or looser. */
import { expect, test } from "bun:test";
import { parseNavigation } from "./book-text-record";

const nested = (levels: number): unknown[] => [
  { label: "Part", href: "a.xhtml", ...(levels > 1 ? { subitems: nested(levels - 1) } : {}) },
];

test("a navigation nests up to 32 levels", () => {
  expect(parseNavigation(nested(32))).toEqual(nested(32) as never);
  expect(parseNavigation(nested(33))).toBeNull();
  expect(parseNavigation([])).toEqual([]);
});

test("one entry without a label or a target, at any level, is no navigation", () => {
  const part = { label: "Part", href: "a.xhtml" };
  for (const bad of [null, [], "a.xhtml", { label: "Part" }, { href: "a.xhtml" }, { ...part, subitems: {} }]) {
    expect(parseNavigation([part, bad])).toBeNull();
    expect(parseNavigation([{ ...part, subitems: [bad] }])).toBeNull();
  }
  for (const value of [null, undefined, {}, "[]"]) expect(parseNavigation(value)).toBeNull();
});
