import { expect, test } from "bun:test";
import {
  isDailySchedule,
  normalizeReminderFields,
  normalizeReminderNote,
  normalizeReminderSchedule,
  normalizeReminderTitle,
} from "./reminders";

test("titles are single-line and bounded; blank notes are none", () => {
  expect(normalizeReminderTitle("  Read \n tonight ")).toBe("Read tonight");
  expect(normalizeReminderTitle(" ")).toBeNull();
  expect(normalizeReminderTitle("x".repeat(121))).toBeNull();
  expect(normalizeReminderNote("  ")).toBeUndefined();
  expect(normalizeReminderNote(undefined)).toBeUndefined();
  expect(normalizeReminderNote("n".repeat(1001))).toBeNull();
  expect(normalizeReminderNote(4)).toBeNull();
});

test("a one-off instant is canonical UTC; loose date strings are refused", () => {
  expect(normalizeReminderSchedule({ kind: "once", at: "2030-01-02T03:04:05+08:00" })).toEqual({
    kind: "once",
    at: "2030-01-01T19:04:05.000Z",
  });
  expect(normalizeReminderSchedule({ kind: "once", at: "2030-01-02" })).toBeNull();
  expect(normalizeReminderSchedule({ kind: "once", at: "Jan 2, 2030" })).toBeNull();
  expect(normalizeReminderSchedule({ kind: "once", at: "2030-01-02T03:04:05Z", repeat: true })).toBeNull();
});

test("weekly schedules hold a 24-hour time and sorted, unique ISO weekdays", () => {
  expect(normalizeReminderSchedule({ kind: "weekly", time: "21:30", weekdays: [7, 1, 1, 3] })).toEqual({
    kind: "weekly",
    time: "21:30",
    weekdays: [1, 3, 7],
  });
  for (const bad of [
    { kind: "weekly", time: "9:30", weekdays: [1] },
    { kind: "weekly", time: "24:00", weekdays: [1] },
    { kind: "weekly", time: "09:30", weekdays: [] },
    { kind: "weekly", time: "09:30", weekdays: [0] },
    { kind: "weekly", time: "09:30", weekdays: [1.5] },
    { kind: "daily", time: "09:30" },
  ]) {
    expect(normalizeReminderSchedule(bad)).toBeNull();
  }
  expect(isDailySchedule({ kind: "weekly", time: "08:00", weekdays: [1, 2, 3, 4, 5, 6, 7] })).toBe(true);
  expect(isDailySchedule({ kind: "weekly", time: "08:00", weekdays: [1, 2] })).toBe(false);
});

test("fields name the first invalid one and default to a notification", () => {
  expect(
    normalizeReminderFields({ title: "Read", schedule: { kind: "weekly", time: "08:00", weekdays: [2] }, note: " " }),
  ).toEqual({ title: "Read", schedule: { kind: "weekly", time: "08:00", weekdays: [2] }, alarm: false });
  expect(() => normalizeReminderFields({ title: "", schedule: {} })).toThrow("title");
  expect(() => normalizeReminderFields({ title: "a", schedule: { kind: "x" } })).toThrow("schedule");
  expect(() =>
    normalizeReminderFields({ title: "a", schedule: { kind: "once", at: "2030-01-01T00:00:00Z" }, alarm: "yes" }),
  ).toThrow("alarm");
  expect(() =>
    normalizeReminderFields({ title: "a", schedule: { kind: "once", at: "2030-01-01T00:00:00Z" }, bookId: "" }),
  ).toThrow("bookId");
});
