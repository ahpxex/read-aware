import { describe, expect, test } from "bun:test";
import { parseReadingLink, parseReminderLink } from "./reminder-delivery";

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

describe("parseReadingLink", () => {
  test("reads where a reading notification leads", () => {
    expect(parseReadingLink("readaware://reading/stats")).toEqual({ reading: "stats", missed: false });
    expect(parseReadingLink("readaware://reading/shelf/")).toEqual({ reading: "shelf", missed: false });
    expect(parseReadingLink("readaware://reading/book/b1")).toEqual({ reading: "book", bookId: "b1", missed: false });
  });

  test("decodes the book id the shell escaped", () => {
    // reminder_delivery::reading_link escapes every non-alphanumeric byte.
    expect(parseReadingLink("readaware://reading/book/book%201%2F%C3%BC")?.bookId).toBe("book 1/ü");
  });

  test("rejects every other link", () => {
    expect(parseReadingLink("readaware://reading/")).toBeNull();
    expect(parseReadingLink("readaware://reading/book/")).toBeNull();
    expect(parseReadingLink("readaware://reading/elsewhere")).toBeNull();
    expect(parseReadingLink("readaware://reminder/stats")).toBeNull();
    expect(parseReadingLink("readaware-dev://reading/stats")).toBeNull();
    expect(parseReadingLink("not a url")).toBeNull();
    expect(parseReminderLink("readaware://reading/stats")).toBeNull();
  });
});
