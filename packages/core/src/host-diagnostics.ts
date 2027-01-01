/** Counts only. No table names, row samples, identifiers, logs or user content. */
export type ProjectionVerification = {
  scope: "event-projections";
  checkedAt: string;
  consistent: boolean;
  eventsReplayed: number;
  driftedTables: number;
  onlyLiveRows: number;
  onlyReplayedRows: number;
};

export type DiagnosticsReportAction = "export" | "send";
