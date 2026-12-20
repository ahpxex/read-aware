/**
 * What the per-book upload backlog says about the account's limits: whether
 * the relay refused files because the library space is full, and whether (and
 * how large) books were refused as too large for the plan. Pure, so Data &
 * Sync can pick the one plan offer that answers what the reader sees.
 */
import { ERR_SYNC_FILE_TOO_LARGE, ERR_SYNC_QUOTA } from "@read-aware/core";
import type { SyncBookBacklogRow } from "@/features/sync";

/** The engine stores a stable code in `lastError` (classifyBlobRejection);
 *  rows written before that carry the relay's raw wording, mapped here once. */
export function rejectionCode(row: SyncBookBacklogRow): string | null {
  const raw = row.lastError ?? "";
  if (/^[a-z-]+\/[a-z-]+$/.test(raw)) return raw;
  if (raw.includes("quota")) return ERR_SYNC_QUOTA;
  if (raw.includes("exceeds")) return ERR_SYNC_FILE_TOO_LARGE;
  return null;
}

const rejectedWith = (row: SyncBookBacklogRow, code: string) =>
  row.pushState === "rejected" && rejectionCode(row) === code;

export type BacklogLimits = {
  /** Some file waits because the account's space is full. */
  quotaBlocked: boolean;
  /** Some file was refused as larger than the plan takes for one book. */
  tooLarge: boolean;
  /** The largest such file's size, when every refused one has a known size. */
  largestTooLarge: number | null;
};

export function backlogLimits(rows: readonly SyncBookBacklogRow[] | null): BacklogLimits {
  const refused = (rows ?? []).filter((row) => rejectedWith(row, ERR_SYNC_FILE_TOO_LARGE));
  const sizes = refused.map((row) => row.byteSize);
  return {
    quotaBlocked: (rows ?? []).some((row) => rejectedWith(row, ERR_SYNC_QUOTA)),
    tooLarge: refused.length > 0,
    largestTooLarge:
      refused.length > 0 && sizes.every((size): size is number => size !== null) ? Math.max(...sizes) : null,
  };
}
