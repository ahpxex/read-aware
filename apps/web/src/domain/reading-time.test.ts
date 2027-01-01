import { expect, test } from "bun:test";
import { normalizeReadingTimeQuery } from "@read-aware/core";

test("query validates date, exact scope, finite limits and copies cursor", () => {
  expect(normalizeReadingTimeQuery()).toEqual({ limit: 50 });
  for (const input of [
    null,
    [],
    { limit: 0 },
    { limit: 101 },
    { limit: NaN },
    { bookId: " " },
    { localDay: "2026-02-30" },
    { after: { bookId: "b", localDay: "2026-01-01", localHour: 24 } },
    { bookId: "a", after: { bookId: "b", localDay: "2026-01-01", localHour: 1 } },
  ]) {
    expect(() => normalizeReadingTimeQuery(input as never)).toThrow();
  }
  const query = { bookId: "b", localDay: "2024-02-29", after: { bookId: "b", localDay: "2024-02-29", localHour: 1 } };
  const accepted = normalizeReadingTimeQuery(query);
  query.after.localHour = 2;
  expect(accepted.after?.localHour).toBe(1);
});
