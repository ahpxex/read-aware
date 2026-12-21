import { expect, test } from "bun:test";
import { isCalendarDate, isTimeOfDay } from "./time-of-day";

test("a time of day is a 24-hour HH:MM", () => {
  expect(["00:00", "07:05", "23:59"].every(isTimeOfDay)).toBe(true);
  expect(["24:00", "7:05", "07:60", "7pm", "", null, 700].some(isTimeOfDay)).toBe(false);
});

test("a calendar date is a YYYY-MM-DD day that exists", () => {
  expect(["2027-01-01", "2028-02-29", "2000-02-29", "0099-12-31", "9999-12-31"].every(isCalendarDate)).toBe(true);
  expect(
    [
      "2027-02-29",
      "1900-02-29",
      "2027-04-31",
      "2027-13-01",
      "2027-00-10",
      "2027-01-00",
      "0000-01-01",
      "2027-1-01",
      "2027-01-01T00:00",
      " 2027-01-01",
      "",
      null,
      20270101,
    ].some(isCalendarDate),
  ).toBe(false);
});
