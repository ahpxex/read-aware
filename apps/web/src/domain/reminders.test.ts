import { describe, expect, test } from "bun:test";
import type { Reminder } from "@read-aware/core";
import { isSpentReminder, REMINDERS_MAX, remindersFull } from "./reminders";

const now = Date.parse("2030-01-07T09:00:00.000Z");
const reminder = (schedule: Reminder["schedule"], id = "r"): Reminder => ({
  id,
  title: "Read",
  schedule,
  alarm: false,
  enabled: true,
  origin: "user",
  createdAt: "2030-01-01T00:00:00.000Z",
  updatedAt: "2030-01-01T00:00:00.000Z",
});
const once = (at: string, id?: string) => reminder({ kind: "once", at }, id);

describe("reminder limit", () => {
  test("a one-off that has rung is spent; one ahead and any repeating one are not", () => {
    expect(isSpentReminder(once("2030-01-07T09:00:00.000Z"), now)).toBe(true);
    expect(isSpentReminder(once("2030-01-07T09:00:01.000Z"), now)).toBe(false);
    expect(isSpentReminder(reminder({ kind: "weekly", time: "08:00", weekdays: [1] }), now)).toBe(false);
  });

  test("only reminders still to ring count toward the limit", () => {
    const ahead = Array.from({ length: REMINDERS_MAX - 1 }, (_, i) => once("2030-02-01T00:00:00.000Z", `a${i}`));
    const spent = Array.from({ length: 10 }, (_, i) => once("2030-01-01T00:00:00.000Z", `s${i}`));
    expect(remindersFull([...ahead, ...spent], now)).toBe(false);
    expect(remindersFull([...ahead, once("2030-03-01T00:00:00.000Z", "last")], now)).toBe(true);
  });
});
