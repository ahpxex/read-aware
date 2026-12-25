import { describe, expect, test } from "bun:test";
import { actionBarCapacity, FINGER_SIZES, POINTER_SIZES, type ActionBarParts } from "./action-bar-fit";

const own = { plugin: false };
const plugin = { plugin: true };
/** A tapped highlight's bar: four colors, note, copy, ask, look up, a dictionary, and remove. */
const mark: ActionBarParts = {
  lead: 4,
  actions: [own, own, own, own, plugin],
  hasMore: false,
  hasTrail: true,
};
/** The room a bar has on a screen of this width: it keeps 10px from each side. */
const on = (screen: number) => screen - 20;

describe("actionBarCapacity", () => {
  test("a pointer's bar shows everything", () => {
    expect(actionBarCapacity(mark, on(1200), POINTER_SIZES)).toBe(5);
  });

  test("on a phone the colors, remove and what is used most stay, and the rest goes behind more", () => {
    expect(actionBarCapacity(mark, on(402), FINGER_SIZES)).toBe(3);
    expect(actionBarCapacity(mark, on(390), FINGER_SIZES)).toBe(3);
    expect(actionBarCapacity(mark, on(360), FINGER_SIZES)).toBe(2);
    expect(actionBarCapacity(mark, on(320), FINGER_SIZES)).toBe(1);
  });

  test("what fits exactly is not put behind more, which would take the same room", () => {
    const three: ActionBarParts = { lead: 0, actions: [own, own, own], hasMore: false, hasTrail: false };
    expect(actionBarCapacity(three, 130, FINGER_SIZES)).toBe(3);
    expect(actionBarCapacity(three, 129, FINGER_SIZES)).toBe(1);
  });

  test("counts the divider only once a plugin's action shows", () => {
    const parts: ActionBarParts = { lead: 0, actions: [own, plugin], hasMore: false, hasTrail: false };
    expect(actionBarCapacity(parts, 95, FINGER_SIZES)).toBe(2);
    expect(actionBarCapacity(parts, 94, FINGER_SIZES)).toBe(1);
  });

  test("leaves only more where nothing fits", () => {
    expect(actionBarCapacity(mark, 100, FINGER_SIZES)).toBe(0);
  });
});
