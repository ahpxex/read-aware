import { expect, test } from "bun:test";
import { normalizeChangesQuery } from "./changes";

test("reminders changes are global: a book-scoped reminders cursor is refused", () => {
  expect(normalizeChangesQuery({ areas: ["reminders", "library"] })).toEqual({ areas: ["library", "reminders"] });
  expect(normalizeChangesQuery({ areas: ["library"], bookId: "b1" })).toEqual({ areas: ["library"], bookId: "b1" });
  expect(() => normalizeChangesQuery({ areas: ["reminders"], bookId: "b1" })).toThrow("Invalid change query");
  expect(() => normalizeChangesQuery({ areas: ["library", "reminders"], bookId: "b1" })).toThrow(
    "Invalid change query",
  );
});
