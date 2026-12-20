import { describe, expect, test } from "bun:test";
import { sessionDraft, type ReadingSessionBucket } from "./reading-session";

const bucket: ReadingSessionBucket = {
  bookId: "b1",
  localDay: "2026-12-20",
  localHour: 10,
  ms: 60_000,
  startedAt: 1_000,
  lastAt: 9_000,
  progress: { locator: "epubcfi(/6/4!/4/2)", progressPercent: 12 },
  positionAt: 5_000,
  positionCounter: 3,
};

function progressOf(draft: ReturnType<typeof sessionDraft>) {
  return (draft.payload as { progress?: Record<string, unknown> }).progress;
}

describe("closing a reading session", () => {
  test("carries the full clock reading the page turn was observed at", () => {
    expect(progressOf(sessionDraft(bucket))).toMatchObject({ observedAt: 5_000, observedCounter: 3 });
  });

  test("a bucket noted before counters were kept reports the wall part alone", () => {
    const progress = progressOf(sessionDraft({ ...bucket, positionCounter: null }));
    expect(progress?.observedAt).toBe(5_000);
    expect(progress).not.toHaveProperty("observedCounter");
  });

  test("a position without its own observation falls back to the session's end", () => {
    const progress = progressOf(sessionDraft({ ...bucket, positionAt: null, positionCounter: null }));
    expect(progress?.observedAt).toBe(9_000);
    expect(progress).not.toHaveProperty("observedCounter");
  });
});
