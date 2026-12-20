import { describe, expect, test } from "bun:test";
import { relocateObservesPosition, sameReadingModeResume } from "./position-observation";
import type { ReadingLocation } from "./shell-dismissal";

const at = (current: number, cfi: string | null = `cfi-${current}`): ReadingLocation => ({ current, cfi });

describe("relocateObservesPosition", () => {
  test("a page the reader turns is a new observation", () => {
    for (const reason of ["page", "snap", "scroll"] as const) {
      expect(relocateObservesPosition({ reason, restoring: false, previous: at(2), next: at(3) })).toBe(true);
    }
  });

  test("a jump the reader asks for, or a turn across a chapter's edge, is one too", () => {
    for (const reason of ["navigation", "selection", undefined] as const) {
      expect(relocateObservesPosition({ reason, restoring: false, previous: at(2), next: at(40) })).toBe(true);
    }
  });

  test("the layout settling after a resize or a font change is not, even where the page numbers shift", () => {
    // The acceptance case: a book left open on one device re-lays out when the
    // window changes size. Recording that as a fresh observation took back a
    // later page read on another device.
    expect(relocateObservesPosition({ reason: "anchor", restoring: false, previous: at(2), next: at(2) })).toBe(false);
    expect(
      relocateObservesPosition({ reason: "anchor", restoring: false, previous: at(2, "a"), next: at(3, "b") }),
    ).toBe(false);
  });

  test("opening the book at its saved place, or moving a standing reader to it, is not", () => {
    for (const reason of ["navigation", "anchor", "scroll", undefined] as const) {
      expect(relocateObservesPosition({ reason, restoring: true, previous: null, next: at(1) })).toBe(false);
      expect(relocateObservesPosition({ reason, restoring: true, previous: at(1), next: at(9) })).toBe(false);
    }
  });

  test("a relocation that lands where the reader already was observes nothing new", () => {
    for (const reason of ["page", "snap", "scroll", "navigation"] as const) {
      expect(relocateObservesPosition({ reason, restoring: false, previous: at(2), next: at(2) })).toBe(false);
    }
  });

  test("starting the book over is the reader's own move", () => {
    expect(relocateObservesPosition({ reason: "navigation", restoring: false, previous: null, next: at(1) })).toBe(
      true,
    );
  });
});

describe("sameReadingModeResume", () => {
  const unit = { modeKey: "sentence", unitId: "u1", contentVersion: "v1", cfi: "epubcfi(/6/4)" };
  test("the same unit is the same resting place", () => {
    expect(sameReadingModeResume(unit, { ...unit })).toBe(true);
    expect(sameReadingModeResume(null, null)).toBe(true);
  });
  test("another unit, mode or edition is not", () => {
    expect(sameReadingModeResume(unit, { ...unit, unitId: "u2" })).toBe(false);
    expect(sameReadingModeResume(unit, { ...unit, modeKey: "paragraph" })).toBe(false);
    expect(sameReadingModeResume(unit, null)).toBe(false);
  });
  test("an unknown resting place matches nothing", () => {
    expect(sameReadingModeResume(undefined, null)).toBe(false);
    expect(sameReadingModeResume(undefined, unit)).toBe(false);
  });
});
