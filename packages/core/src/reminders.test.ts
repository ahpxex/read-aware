import { expect, test } from "bun:test";
import {
  EVERY_WEEKDAY,
  isDailySchedule,
  normalizeReminderFields,
  normalizeReminderNote,
  normalizeReminderSchedule,
  normalizeReminderTitle,
  reminderLocalInstant,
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

test("a local date and time name an instant only when the calendar has it", () => {
  const instant = (date: string, time: string) => {
    const at = reminderLocalInstant(date, time);
    return at && [at.getFullYear(), at.getMonth() + 1, at.getDate(), at.getHours(), at.getMinutes()];
  };
  expect(instant("2030-01-01", "00:00")).toEqual([2030, 1, 1, 0, 0]);
  expect(instant("2030-12-31", "23:59")).toEqual([2030, 12, 31, 23, 59]);
  expect(instant("2028-02-29", "09:30")).toEqual([2028, 2, 29, 9, 30]);
  for (const [date, time] of [
    ["2030-02-29", "09:30"],
    ["2030-04-31", "09:30"],
    ["2030-13-01", "09:30"],
    ["2030-00-10", "09:30"],
    ["2030-01-00", "09:30"],
    ["2030-1-1", "09:30"],
    ["2030-01-01", "24:00"],
    ["2030-01-01", "09:60"],
    ["2030-01-01", "9:30"],
    ["", "09:30"],
    ["2030-01-01", ""],
  ] as const)
    expect(reminderLocalInstant(date, time), `${date} ${time}`).toBeNull();
});

test("a reminder keeps its note, its alarm and its book, and every day of a daily one", () => {
  const schedule = { kind: "weekly" as const, time: "08:00", weekdays: [...EVERY_WEEKDAY] };
  const reminder = { title: "Read", note: "Ten pages", schedule, alarm: true, bookId: "book" };
  expect(normalizeReminderFields(reminder)).toEqual(reminder);
  expect(EVERY_WEEKDAY).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(isDailySchedule(schedule)).toBe(true);
  expect(normalizeReminderFields({ title: "Read", schedule, bookId: null })).toEqual({
    title: "Read",
    schedule,
    alarm: false,
  });
});
