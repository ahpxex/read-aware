import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type { Reminder } from "@read-aware/core";
import { fieldsFromForm, formFromReminder, isoWeekday, localInstant, newReminderForm } from "./reminder-form";
import { scheduleSummary, wallTime, weekdayName, weekdayOrder } from "./reminder-summary";

const now = new Date(2030, 0, 7, 9, 20); // Monday 09:20 local

describe("reminder form", () => {
  test("a new form starts at the next whole hour, as a one-off", () => {
    const form = newReminderForm(now);
    expect(form).toMatchObject({ repeat: "once", date: "2030-01-07", time: "10:00", weekdays: [1], alarm: false });
    expect(newReminderForm(new Date(2030, 0, 7, 23, 30))).toMatchObject({ date: "2030-01-08", time: "00:00" });
  });

  test("a one-off stores the instant its local date and time name, and must be ahead", () => {
    const form = { ...newReminderForm(now), title: "  Read  ", note: " " };
    const result = fieldsFromForm(form, now);
    expect(result).toEqual({
      fields: {
        title: "Read",
        alarm: false,
        schedule: { kind: "once", at: localInstant("2030-01-07", "10:00")!.toISOString() },
      },
    });
    expect(fieldsFromForm({ ...form, time: "09:00" }, now)).toEqual({ error: "past" });
    expect(fieldsFromForm({ ...form, date: "2030-02-30" }, now)).toEqual({ error: "date" });
    expect(fieldsFromForm({ ...form, title: " " }, now)).toEqual({ error: "title" });
  });

  test("daily covers every weekday; weekly needs at least one", () => {
    const base = { ...newReminderForm(now), title: "Read", time: "21:30" };
    expect(fieldsFromForm({ ...base, repeat: "daily" }, now)).toMatchObject({
      fields: { schedule: { kind: "weekly", time: "21:30", weekdays: [1, 2, 3, 4, 5, 6, 7] } },
    });
    expect(fieldsFromForm({ ...base, repeat: "weekly", weekdays: [5, 1, 5] }, now)).toMatchObject({
      fields: { schedule: { kind: "weekly", weekdays: [1, 5] } },
    });
    expect(fieldsFromForm({ ...base, repeat: "weekly", weekdays: [] }, now)).toEqual({ error: "weekdays" });
  });

  test("an existing reminder round-trips through the form", () => {
    const reminder: Reminder = {
      id: "r",
      title: "Read",
      note: "Chapter 3",
      schedule: { kind: "weekly", time: "08:05", weekdays: [1, 2, 3, 4, 5, 6, 7] },
      alarm: true,
      bookId: "b",
      enabled: true,
      origin: "agent",
      createdAt: "",
      updatedAt: "",
    };
    const form = formFromReminder(reminder);
    expect(form).toMatchObject({ repeat: "daily", time: "08:05", alarm: true, bookId: "b", note: "Chapter 3" });
    expect(fieldsFromForm(form, now)).toEqual({
      fields: {
        title: "Read",
        note: "Chapter 3",
        alarm: true,
        bookId: "b",
        schedule: reminder.schedule,
      },
    });
    const once = formFromReminder({
      ...reminder,
      schedule: { kind: "once", at: new Date(2030, 0, 9, 7, 45).toISOString() },
    });
    expect(once).toMatchObject({ repeat: "once", date: "2030-01-09", time: "07:45", weekdays: [3] });
  });

  test("ISO weekdays start on Monday", () => {
    expect(isoWeekday(new Date(2030, 0, 6))).toBe(7);
    expect(isoWeekday(new Date(2030, 0, 7))).toBe(1);
  });
});

describe("schedule summary", () => {
  // A stand-in translator that shows which key and values were asked for.
  const t = ((key: string, options?: Record<string, unknown>) =>
    key === "reminders.schedule.separator"
      ? ", "
      : `${key}:${JSON.stringify(options ?? {})}`) as unknown as TFunction<"settings">;

  test("names weekdays and times in the locale", () => {
    expect(weekdayName(1, "en-US")).toBe("Mon");
    expect(weekdayName(7, "en-US", "long")).toBe("Sunday");
    expect(wallTime("21:05", "en-US")).toBe("9:05 PM");
    expect(wallTime("21:05", "de-DE")).toBe("21:05");
  });

  test("daily, weekly and one-off read differently", () => {
    expect(scheduleSummary({ kind: "weekly", time: "21:00", weekdays: [1, 2, 3, 4, 5, 6, 7] }, t, "de-DE")).toBe(
      'reminders.schedule.daily:{"time":"21:00"}',
    );
    expect(scheduleSummary({ kind: "weekly", time: "08:30", weekdays: [1, 3] }, t, "en-US")).toBe(
      'reminders.schedule.weekly:{"weekdays":"Mon, Wed","time":"8:30 AM"}',
    );
    // How the date and time join ("Jan 9 at 7:45" or "Jan 9, 7:45") is the
    // ICU build's data, not ours: Apple's ICU and the one Bun bundles on
    // Linux differ. What the summary owns is the parts and the year rule.
    const at = new Date(2030, 0, 9, 7, 45);
    const once = scheduleSummary({ kind: "once", at: at.toISOString() }, t, "en-US", now);
    for (const part of ["Wed", "Jan 9", "7:45 AM"]) expect(once).toContain(part);
    expect(once).not.toContain("2030");
    const nextYear = new Date(2031, 0, 9, 7, 45);
    expect(scheduleSummary({ kind: "once", at: nextYear.toISOString() }, t, "en-US", now)).toContain("2031");
  });
});

describe("week order", () => {
  test("follows the locale's first day, else Monday", () => {
    expect(weekdayOrder("en-US")).toEqual([7, 1, 2, 3, 4, 5, 6]);
    expect(weekdayOrder("de")).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(weekdayOrder("not a locale")).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});
