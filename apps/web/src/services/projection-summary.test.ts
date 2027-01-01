import { expect, test } from "bun:test";
import type { ProjectionReport } from "../platform/projection-verification";
import { projectionVerificationSummary } from "./projection-summary";

const report: ProjectionReport = {
  consistent: false,
  eventsReplayed: 12,
  drift: [
    { table: "private-table", onlyLive: 2, onlyReplayed: 1, samples: ["PRIVATE ROW CONTENT"] },
    { table: "another-table", onlyLive: 0, onlyReplayed: 3, samples: ["PRIVATE ID"] },
  ],
};

test("verification exposes aggregate counts only and fails closed on malformed reports", () => {
  const result = projectionVerificationSummary(report);
  expect(result).toEqual({
    scope: "event-projections",
    checkedAt: expect.any(String),
    consistent: false,
    eventsReplayed: 12,
    driftedTables: 2,
    onlyLiveRows: 2,
    onlyReplayedRows: 4,
  });
  expect(JSON.stringify(result)).not.toContain("private");
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
  for (const value of [
    null,
    {},
    { ...report, consistent: true },
    { ...report, eventsReplayed: -1 },
    { ...report, drift: [null] },
    { ...report, drift: [{ onlyLive: 0, onlyReplayed: 0 }] },
    { ...report, drift: [{ onlyLive: 1.5, onlyReplayed: 0 }] },
  ])
    expect(() => projectionVerificationSummary(value)).toThrow();
  expect(projectionVerificationSummary({ consistent: true, eventsReplayed: 0, drift: [] })).toMatchObject({
    consistent: true,
    driftedTables: 0,
  });
});
