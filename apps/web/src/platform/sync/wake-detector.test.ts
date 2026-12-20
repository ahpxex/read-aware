import { expect, test } from "bun:test";
import { sleptBetween, WAKE_THRESHOLD_MS } from "./wake-detector";

const at = (wallMs: number, monotonicMs: number) => ({ wallMs, monotonicMs });

test("time on the wall clock that the monotonic clock never saw is sleep", () => {
  expect(sleptBetween(at(0, 0), at(3_600_000 + 15_000, 15_000))).toBe(3_600_000);
});

test("late or throttled checks advance both clocks and are not sleep", () => {
  expect(sleptBetween(at(0, 0), at(600_000, 600_000))).toBe(0);
  // Clock skew below the threshold (a small NTP slew) is ignored as well.
  expect(sleptBetween(at(0, 0), at(15_000 + WAKE_THRESHOLD_MS, 15_000))).toBe(0);
});

test("a wall clock set backwards is not sleep", () => {
  expect(sleptBetween(at(1_000_000, 0), at(0, 15_000))).toBe(0);
});
