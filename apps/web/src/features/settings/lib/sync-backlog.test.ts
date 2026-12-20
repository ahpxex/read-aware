import { expect, test } from "bun:test";
import { ERR_SYNC_FILE_TOO_LARGE, ERR_SYNC_QUOTA } from "@read-aware/core";
import type { SyncBookBacklogRow } from "@/features/sync";
import { backlogLimits, rejectionCode } from "./sync-backlog";

const MB = 1024 * 1024;
const row = (patch: Partial<SyncBookBacklogRow>): SyncBookBacklogRow => ({
  bookId: "b",
  title: "Pale Fire",
  byteSize: 18 * MB,
  pushState: "pending",
  lastError: null,
  localBytes: true,
  ...patch,
});

test("stable codes pass through, and older rows' relay wording maps to them", () => {
  expect(rejectionCode(row({ lastError: ERR_SYNC_QUOTA }))).toBe(ERR_SYNC_QUOTA);
  expect(rejectionCode(row({ lastError: "account blob quota exceeded" }))).toBe(ERR_SYNC_QUOTA);
  expect(rejectionCode(row({ lastError: "blob exceeds 52428800 bytes" }))).toBe(ERR_SYNC_FILE_TOO_LARGE);
  expect(rejectionCode(row({ lastError: "network timeout" }))).toBeNull();
});

test("a backlog says whether the space is full and how large the refused books are", () => {
  expect(backlogLimits(null)).toEqual({ quotaBlocked: false, tooLarge: false, largestTooLarge: null });
  const limits = backlogLimits([
    row({ pushState: "rejected", lastError: ERR_SYNC_QUOTA }),
    row({ pushState: "rejected", lastError: ERR_SYNC_FILE_TOO_LARGE, byteSize: 80 * MB }),
    row({ pushState: "rejected", lastError: "blob exceeds 52428800 bytes", byteSize: 60 * MB }),
    // Only refusals count: a failed upload carrying the same text will retry.
    row({ pushState: "failed", lastError: ERR_SYNC_FILE_TOO_LARGE, byteSize: 900 * MB }),
  ]);
  expect(limits).toEqual({ quotaBlocked: true, tooLarge: true, largestTooLarge: 80 * MB });
});

test("a refused book of unknown size leaves the largest size unknown", () => {
  expect(backlogLimits([row({ pushState: "rejected", lastError: ERR_SYNC_FILE_TOO_LARGE, byteSize: null })])).toEqual({
    quotaBlocked: false,
    tooLarge: true,
    largestTooLarge: null,
  });
});
