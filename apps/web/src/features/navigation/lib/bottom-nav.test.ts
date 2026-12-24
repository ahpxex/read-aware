import { describe, expect, test } from "bun:test";
import { splitBottomNav } from "./bottom-nav";

const pages = (...names: string[]) => names.map((topNav) => ({ topNav }));
const names = (list: { topNav: string }[]) => list.map(({ topNav }) => topNav);

describe("a phone's bottom bar", () => {
  test("holds up to five destinations in their order", () => {
    const { shown, folded } = splitBottomNav(pages("a", "b", "c", "d", "e"), "a");
    expect(names(shown)).toEqual(["a", "b", "c", "d", "e"]);
    expect(folded).toEqual([]);
  });

  test("leaves the rest to the More menu, but for the page that is open", () => {
    const seven = pages("a", "b", "c", "d", "e", "f", "g");
    expect(names(splitBottomNav(seven, "b").folded)).toEqual(["f", "g"]);
    const onLast = splitBottomNav(seven, "g");
    expect(names(onLast.shown)).toEqual(["a", "b", "c", "d", "g"]);
    expect(names(onLast.folded)).toEqual(["e", "f"]);
  });

  test("shows a page outside it as none of its own", () => {
    expect(names(splitBottomNav(pages("a", "b"), "elsewhere").shown)).toEqual(["a", "b"]);
  });
});
