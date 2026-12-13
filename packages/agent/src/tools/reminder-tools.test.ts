import { expect, test } from "bun:test";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { Id } from "@read-aware/core";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildReminderTools, localWallTime, scheduleFromParams } from "./reminder-tools";

const now = new Date(2030, 0, 7, 9, 20, 40); // Monday 09:20:40 local

function fixture() {
  const { deps, stores } = createInMemoryDeps({ books: [{ id: "book" as Id, title: "Book" }] });
  const tools = buildReminderTools({ kind: "global", threadId: "t" }, deps);
  return { deps, stores, tool: (name: string) => tools.find((tool) => tool.name === name)! };
}
const parsed = (result: AgentToolResult<unknown>) => {
  if (result.content[0]?.type !== "text") throw new Error("Expected text result");
  return JSON.parse(result.content[0].text);
};

test("one-offs come from minutes ahead or a local date and time, never the past", () => {
  expect(scheduleFromParams({ title: "t", inMinutes: 20 }, now)).toEqual({
    kind: "once",
    at: new Date(2030, 0, 7, 9, 40).toISOString(),
  });
  expect(scheduleFromParams({ title: "t", time: "21:00" }, now)).toEqual({
    kind: "once",
    at: new Date(2030, 0, 7, 21, 0).toISOString(),
  });
  expect(scheduleFromParams({ title: "t", date: "2030-01-09", time: "07:05" }, now)).toEqual({
    kind: "once",
    at: new Date(2030, 0, 9, 7, 5).toISOString(),
  });
  expect(() => scheduleFromParams({ title: "t", time: "08:00" }, now)).toThrow(
    expect.objectContaining({ code: "reminders/in-the-past" }),
  );
  for (const bad of [
    { time: "25:00" },
    { date: "2030-02-30", time: "08:00" },
    { inMinutes: 5, time: "10:00" },
    {},
    { repeat: "weekly" as const, time: "08:00" },
    { repeat: "daily" as const, inMinutes: 5, time: "08:00" },
  ])
    expect(() => scheduleFromParams({ title: "t", ...bad }, now)).toThrow(
      expect.objectContaining({ code: "reminders/invalid-input" }),
    );
});

test("repeating reminders keep their wall-clock time and canonical weekdays", () => {
  expect(scheduleFromParams({ title: "t", repeat: "daily", time: "22:00" }, now)).toEqual({
    kind: "weekly",
    time: "22:00",
    weekdays: [1, 2, 3, 4, 5, 6, 7],
  });
  expect(scheduleFromParams({ title: "t", repeat: "weekly", time: "07:30", weekdays: [5, 1, 5] }, now)).toEqual({
    kind: "weekly",
    time: "07:30",
    weekdays: [1, 5],
  });
});

test("set_reminder creates and changes reminders, and list_reminders reports local time", async () => {
  const { stores, tool } = fixture();
  const created = parsed(
    await tool("set_reminder").execute("s", {
      title: "Read",
      repeat: "daily",
      time: "22:00",
      alarm: true,
      bookId: "book",
    }),
  );
  expect(created.reminder).toMatchObject({
    title: "Read",
    repeat: "daily",
    time: "22:00",
    alarm: true,
    bookId: "book",
  });
  expect(created.now).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} (Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/u);
  await tool("set_reminder").execute("u", {
    reminderId: created.reminder.id,
    title: "Read more",
    repeat: "daily",
    time: "21:30",
  });
  expect(stores.reminders[0]).toMatchObject({ title: "Read more", alarm: false, schedule: { time: "21:30" } });
  expect(stores.reminders[0]?.bookId).toBeUndefined();
  const listed = parsed(await tool("list_reminders").execute("l", {}));
  expect(listed.reminders).toHaveLength(1);
  expect(typeof listed.timeZone).toBe("string");
  await expect(
    tool("set_reminder").execute("b", { title: "Read", inMinutes: 5, bookId: "missing" }),
  ).rejects.toMatchObject({ code: "reader/book-not-found" });
});

test("manage_reminder switches freely but deletes only with permission", async () => {
  const { deps, stores, tool } = fixture();
  const { reminder } = parsed(await tool("set_reminder").execute("s", { title: "Read", inMinutes: 30 }));
  await tool("manage_reminder").execute("d", { action: "disable", reminderId: reminder.id });
  expect(stores.reminders[0]?.enabled).toBe(false);

  deps.interactions.request = async () => ({ cancelled: true });
  expect(
    parsed(await tool("manage_reminder").execute("x", { action: "delete", reminderId: reminder.id })),
  ).toMatchObject({
    deleted: false,
  });
  expect(stores.reminders).toHaveLength(1);

  const approving = fixture();
  const second = parsed(await approving.tool("set_reminder").execute("s", { title: "Read", inMinutes: 30 })).reminder;
  expect(
    parsed(await approving.tool("manage_reminder").execute("x", { action: "delete", reminderId: second.id })),
  ).toMatchObject({ deleted: true });
  expect(approving.stores.reminders).toEqual([]);
  expect(approving.stores.interactions).toMatchObject([{ kind: "permission", action: "delete-reminder" }]);
});

test("local wall time names the weekday", () => {
  expect(localWallTime(now)).toBe("2030-01-07 09:20 Mon");
});
