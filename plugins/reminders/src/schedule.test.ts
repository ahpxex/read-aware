import { expect, test } from "bun:test";
import {
  fieldsFromForm,
  formFromReminder,
  formFromValues,
  formValues,
  localInstant,
  newReminderForm,
  type Reminder,
  ReminderInputError,
  scheduleFromParams,
  scheduleSummary,
  weekdayOrder,
} from "./schedule";

const NOW = new Date(2030, 0, 7, 9, 30); // Monday
const words = {
  daily: (time: string) => `Every day at ${time}`,
  weekly: (weekdays: string, time: string) => `${weekdays} at ${time}`,
  separator: ", ",
};

const reminder = (overrides: Partial<Reminder> = {}): Reminder => ({
  id: "r1",
  title: "Read",
  schedule: { kind: "weekly", time: "21:00", weekdays: [1, 3] },
  alarm: false,
  enabled: true,
  origin: "user",
  createdAt: NOW.toISOString(),
  updatedAt: NOW.toISOString(),
  ...overrides,
});

test("a fresh form starts at the next whole hour, on that day's weekday", () => {
  expect(newReminderForm(NOW)).toEqual({
    title: "",
    note: "",
    repeat: "once",
    date: "2030-01-07",
    time: "10:00",
    weekdays: [1],
    alarm: false,
  });
});

test("the form names the first field to fix, in the reader's order", () => {
  const form = { ...newReminderForm(NOW), title: "  " };
  expect(fieldsFromForm(form, NOW)).toEqual({ error: "title" });
  expect(fieldsFromForm({ ...form, title: "x".repeat(121) }, NOW)).toEqual({ error: "title" });
  expect(fieldsFromForm({ ...form, title: "Read", note: "n".repeat(1001) }, NOW)).toEqual({ error: "note" });
  expect(fieldsFromForm({ ...form, title: "Read", date: "2030-02-30" }, NOW)).toEqual({ error: "date" });
  expect(fieldsFromForm({ ...form, title: "Read", time: "09:30" }, NOW)).toEqual({ error: "past" });
  expect(fieldsFromForm({ ...form, title: "Read", repeat: "weekly", weekdays: [] }, NOW)).toEqual({
    error: "weekdays",
  });
});

test("a one-off stores the instant its local date and time name; repeats keep the wall time", () => {
  const form = { ...newReminderForm(NOW), title: " Read   a chapter ", note: "  ", alarm: true, bookId: "b1" };
  expect(fieldsFromForm(form, NOW)).toEqual({
    fields: {
      title: "Read a chapter",
      alarm: true,
      bookId: "b1",
      schedule: { kind: "once", at: new Date(2030, 0, 7, 10, 0).toISOString() },
    },
  });
  expect(fieldsFromForm({ ...form, repeat: "daily" }, NOW)).toEqual({
    fields: {
      title: "Read a chapter",
      alarm: true,
      bookId: "b1",
      schedule: { kind: "weekly", time: "10:00", weekdays: [1, 2, 3, 4, 5, 6, 7] },
    },
  });
  expect(fieldsFromForm({ ...form, repeat: "weekly", weekdays: [5, 1, 5] }, NOW)).toMatchObject({
    fields: { schedule: { kind: "weekly", time: "10:00", weekdays: [1, 5] } },
  });
});

test("a stored reminder round-trips through the editor's field values, keeping its book", () => {
  const stored = reminder({ note: "Chapter 3", bookId: "b1", alarm: true });
  const form = formFromReminder(stored, NOW);
  expect(form).toMatchObject({ repeat: "weekly", time: "21:00", weekdays: [1, 3], note: "Chapter 3", bookId: "b1" });
  const values = formValues(form);
  expect(values.weekdays).toEqual(["1", "3"]);
  expect(formFromValues(values, stored.bookId)).toEqual(form);
  expect(
    formFromReminder(reminder({ schedule: { kind: "weekly", time: "07:00", weekdays: [1, 2, 3, 4, 5, 6, 7] } })),
  ).toMatchObject({ repeat: "daily" });
});

test("impossible local dates name no instant", () => {
  expect(localInstant("2030-02-30", "10:00")).toBeNull();
  expect(localInstant("2030-01-07", "24:00")).toBeNull();
  expect(localInstant("2030-01-07", "10:00")?.getHours()).toBe(10);
});

test("a schedule reads as a moment, every day, or its weekdays", () => {
  expect(scheduleSummary(reminder().schedule, words, "en-US")).toBe("Mon, Wed at 9:00 PM");
  expect(scheduleSummary({ kind: "weekly", time: "07:00", weekdays: [1, 2, 3, 4, 5, 6, 7] }, words, "en-US")).toBe(
    "Every day at 7:00 AM",
  );
  // The engine's ICU words the joint ("Jan 8, 7:05" or "Jan 8 at 7:05"); the parts are what matter.
  const once = scheduleSummary({ kind: "once", at: new Date(2030, 0, 8, 7, 5).toISOString() }, words, "en-US", NOW);
  expect(once).toMatch(/^Tue, Jan 8\b.*7:05\sAM$/u);
  expect(once).not.toContain("2030");
});

test("the week runs in the locale's order", () => {
  expect(weekdayOrder("en-US")[0]).toBe(7);
  expect(weekdayOrder("de-DE")[0]).toBe(1);
  expect(weekdayOrder("not a tag")).toEqual([1, 2, 3, 4, 5, 6, 7]);
});

test("the Agent's parameters become a schedule in the device's zone", () => {
  expect(scheduleFromParams({ inMinutes: 20 }, NOW)).toEqual({
    kind: "once",
    at: new Date(2030, 0, 7, 9, 50).toISOString(),
  });
  expect(scheduleFromParams({ time: "21:00" }, NOW)).toEqual({
    kind: "once",
    at: new Date(2030, 0, 7, 21, 0).toISOString(),
  });
  expect(scheduleFromParams({ repeat: "weekly", time: "08:00", weekdays: [3, 1, 3] }, NOW)).toEqual({
    kind: "weekly",
    time: "08:00",
    weekdays: [1, 3],
  });
  const code = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return error instanceof ReminderInputError ? error.code : "other";
    }
    return null;
  };
  expect(code(() => scheduleFromParams({ time: "08:00" }, NOW))).toBe("reminders/in-the-past");
  expect(code(() => scheduleFromParams({ inMinutes: 5, time: "10:00" }, NOW))).toBe("reminders/invalid-input");
  expect(code(() => scheduleFromParams({ repeat: "weekly", time: "08:00" }, NOW))).toBe("reminders/invalid-input");
  expect(code(() => scheduleFromParams({ repeat: "daily", time: "8am" }, NOW))).toBe("reminders/invalid-input");
  expect(code(() => scheduleFromParams({ repeat: "daily", time: "08:00", date: "2030-01-08" }, NOW))).toBe(
    "reminders/invalid-input",
  );
});
