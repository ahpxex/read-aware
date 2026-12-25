import { describe, expect, test } from "bun:test";
import { relocateKeepsNoteCard, relocateKeepsPassage } from "./relocate-passage";
import type { ReadingLocation } from "./shell-dismissal";

const at = (current: number, cfi: string | null = `cfi-${current}`): ReadingLocation => ({ current, cfi });

describe("relocateKeepsPassage", () => {
  test("the layout settling around a reader who has not moved keeps the passage", () => {
    expect(relocateKeepsPassage({ reason: "anchor", previous: at(2), next: at(2) })).toBe(true);
  });

  test("a re-layout that changed the reader's place lets go of it", () => {
    expect(relocateKeepsPassage({ reason: "anchor", previous: at(2), next: at(3) })).toBe(false);
    expect(relocateKeepsPassage({ reason: "anchor", previous: at(2, "cfi-a"), next: at(2, "cfi-b") })).toBe(false);
  });

  test("moving or jumping lets go of it, even back to the same place", () => {
    for (const reason of ["page", "snap", "scroll", "navigation", "selection", undefined] as const) {
      expect(relocateKeepsPassage({ reason, previous: at(2), next: at(2) })).toBe(false);
    }
  });

  test("the first relocation of a book has nothing to keep", () => {
    expect(relocateKeepsPassage({ reason: "anchor", previous: null, next: at(1) })).toBe(false);
  });
});

describe("relocateKeepsNoteCard", () => {
  const tablet = {
    phone: false,
    screenKeyboard: true,
    reason: "anchor",
    openedAtWidth: 1032,
    width: 1032,
  } as const;

  test("a tablet's keyboard laying the page out again keeps the card it came up for", () => {
    expect(relocateKeepsNoteCard(tablet)).toBe(true);
  });

  test("turning the tablet or the page closes it", () => {
    expect(relocateKeepsNoteCard({ ...tablet, width: 1376 })).toBe(false);
    for (const reason of ["page", "snap", "scroll", "navigation", "selection", undefined] as const)
      expect(relocateKeepsNoteCard({ ...tablet, reason })).toBe(false);
  });

  test("a computer, which has no keyboard on its screen, closes it on any re-layout", () => {
    expect(relocateKeepsNoteCard({ ...tablet, screenKeyboard: false })).toBe(false);
  });

  test("a phone's sheet covers the page and stays", () => {
    expect(relocateKeepsNoteCard({ ...tablet, phone: true, reason: "page", width: 874 })).toBe(true);
  });
});
