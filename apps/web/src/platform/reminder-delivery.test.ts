import { describe, expect, test } from "bun:test";
import { parseReminderLink } from "./reminder-delivery";

describe("parseReminderLink", () => {
  test("reads the reminder and its book", () => {
    expect(parseReminderLink("readaware://reminder/r1?book=b2")).toEqual({
      reminderId: "r1",
      bookId: "b2",
      missed: false,
    });
  });

  test("a reminder without a book, in any scheme case, with whitespace", () => {
    expect(parseReminderLink("  READAWARE://reminder/r1/ ")).toEqual({ reminderId: "r1", missed: false });
  });

  test("decodes an escaped id", () => {
    expect(parseReminderLink("readaware://reminder/a%20b")?.reminderId).toBe("a b");
  });

  test("rejects every other link", () => {
    expect(parseReminderLink("readaware://reminder/")).toBeNull();
    expect(parseReminderLink("readaware://reminder/a/b")).toBeNull();
    expect(parseReminderLink("readaware://reminder/a%ZZ")).toBeNull();
    expect(parseReminderLink("readaware://sync/login/tok")).toBeNull();
    expect(parseReminderLink("readaware-dev://reminder/r1")).toBeNull();
    expect(parseReminderLink("https://reminder/r1")).toBeNull();
    expect(parseReminderLink("not a url")).toBeNull();
  });
});
