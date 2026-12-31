import { expect, test } from "bun:test";
import { dayOf, progress } from "./goal";

const MINUTE = 60_000;
const daily = (minutes: Record<string, number>) =>
  Object.fromEntries(Object.entries(minutes).map(([day, spent]) => [day, spent * MINUTE]));

test("a day not begun, on the way, and done", () => {
  expect(progress({}, 30, "2027-01-01")).toEqual({ minutes: 0, goal: 30, met: false, streak: 0 });
  expect(progress(daily({ "2027-01-01": 29.9 }), 30, "2027-01-01")).toMatchObject({ minutes: 29, met: false });
  expect(progress(daily({ "2027-01-01": 30 }), 30, "2027-01-01")).toMatchObject({ met: true, streak: 1 });
});

test("the days in a row run over the turn of a month and a year, and stop at one that fell short", () => {
  const read = daily({ "2026-12-29": 10, "2026-12-30": 31, "2026-12-31": 45, "2027-01-01": 30 });
  expect(progress(read, 30, "2027-01-01").streak).toBe(3);
  // Today still open does not break what was kept up until yesterday.
  expect(progress(read, 30, "2027-01-02").streak).toBe(3);
  expect(progress(read, 30, "2027-01-03").streak).toBe(0);
});

test("a day the clocks change on is one day", () => {
  const read = daily({ "2027-03-27": 30, "2027-03-28": 30, "2027-03-29": 30 });
  expect(progress(read, 30, "2027-03-29").streak).toBe(3);
});

test("the day is the reader's own, not the one in Greenwich", () => {
  expect(dayOf(new Date(2027, 0, 1, 0, 5))).toBe("2027-01-01");
  expect(dayOf(new Date(2027, 0, 1, 23, 55))).toBe("2027-01-01");
});
