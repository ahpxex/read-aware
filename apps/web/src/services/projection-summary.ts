import { AppError, type ProjectionVerification } from "@read-aware/core";

function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new AppError("db/error", "Invalid projection verification count");
  }
  return value;
}

export function projectionVerificationSummary(value: unknown): ProjectionVerification {
  if (
    !value ||
    typeof value !== "object" ||
    !("consistent" in value) ||
    typeof value.consistent !== "boolean" ||
    !("eventsReplayed" in value) ||
    !("drift" in value) ||
    !Array.isArray(value.drift)
  ) {
    throw new AppError("db/error", "Invalid projection verification report");
  }
  let onlyLiveRows = 0,
    onlyReplayedRows = 0;
  for (const row of value.drift) {
    if (!row || typeof row !== "object" || !("onlyLive" in row) || !("onlyReplayed" in row)) {
      throw new AppError("db/error", "Invalid projection drift report");
    }
    onlyLiveRows = count(onlyLiveRows + count(row.onlyLive));
    onlyReplayedRows = count(onlyReplayedRows + count(row.onlyReplayed));
  }
  if (
    value.consistent !== (value.drift.length === 0) ||
    (value.drift.length > 0 && onlyLiveRows + onlyReplayedRows === 0)
  ) {
    throw new AppError("db/error", "Inconsistent projection verification report");
  }
  return {
    scope: "event-projections",
    checkedAt: new Date().toISOString(),
    consistent: value.consistent,
    eventsReplayed: count(value.eventsReplayed),
    driftedTables: value.drift.length,
    onlyLiveRows,
    onlyReplayedRows,
  };
}
