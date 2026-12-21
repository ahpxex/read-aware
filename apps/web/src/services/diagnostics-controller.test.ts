import { actorCause, causalActor, eventCause } from "../platform/domain-actor";
import { expect, test } from "bun:test";
import { AppError } from "@read-aware/core";
import { HostDiagnosticsService, projectionVerificationSummary } from "./diagnostics-controller";
import { verifyProjectionReport, type ProjectionReport } from "../platform/projection-verification";
import { installNativeShell } from "@tests/helpers/native-shell";

const report: ProjectionReport = {
  consistent: false,
  eventsReplayed: 12,
  drift: [
    { table: "private-table", onlyLive: 2, onlyReplayed: 1, samples: ["PRIVATE ROW CONTENT"] },
    { table: "another-table", onlyLive: 0, onlyReplayed: 3, samples: ["PRIVATE ID"] },
  ],
};
const requestReport = async (action: import("@read-aware/core").DiagnosticsReportAction) => ({
  action,
  status: "cancelled" as const,
});

test("report service forwards final outcomes and strips private error details", async () => {
  const signal = new AbortController().signal;
  const service = new HostDiagnosticsService(
    {
      supported: () => true,
      verify: async () => report,
      requestReport: async (action, received) => {
        expect(received).toBe(signal);
        if (action === "send") throw new AppError("sync/server", "PRIVATE upload detail");
        return { action, status: "cancelled" };
      },
    },
    () => {},
  );
  expect(await service.requestReport("export", signal)).toEqual({ action: "export", status: "cancelled" });
  await expect(service.requestReport("send", signal)).rejects.toMatchObject({
    code: "sync/server",
    message: "Diagnostic report action failed",
  });
  await expect(service.requestReport("send", AbortSignal.abort(Error("cancel")))).rejects.toThrow("cancel");
});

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

test("call cancellation releases the waiter, not the shared native operation; every result is independent", async () => {
  const gate = Promise.withResolvers<unknown>();
  let calls = 0;
  const service = new HostDiagnosticsService(
    {
      requestReport,
      supported: () => true,
      verify: () => {
        calls++;
        return gate.promise;
      },
    },
    () => {},
  );
  const controller = new AbortController();
  const origin = causalActor("plugin:diagnostics");
  const cancelled = service.verifyProjections(controller.signal, origin);
  expect(service.verificationConditions()).toContainEqual(
    expect.objectContaining({ reason: "projection-verification-shared", state: "satisfied" }),
  );
  const sibling = service.verifyProjections();
  controller.abort(new Error("cancel waiter"));
  await expect(cancelled).rejects.toThrow("cancel waiter");
  const later = service.verifyProjections();
  expect(calls).toBe(1);
  gate.resolve(report);
  const [first, second] = await Promise.all([sibling, later]);
  expect(eventCause(first)).toEqual(actorCause(origin));
  expect(eventCause(second)).toEqual(actorCause(origin));
  first.onlyLiveRows = 999;
  expect(second.onlyLiveRows).toBe(2);
  expect(first.checkedAt).toBe(second.checkedAt);
  await service.verifyProjections();
  expect(calls).toBe(2);
});

test("unsupported and pre-aborted calls do not dispatch; incomplete logs and failures never mean consistent", async () => {
  const errors: unknown[] = [];
  let calls = 0,
    supported = false;
  const failure = new AppError("sync/log-incomplete", "backfill pending");
  const service = new HostDiagnosticsService(
    {
      requestReport,
      supported: () => supported,
      verify: async () => {
        calls++;
        throw failure;
      },
    },
    (error) => errors.push(error),
  );
  expect(service.verificationConditions()).toContainEqual(
    expect.objectContaining({ reason: "projection-verification-unsupported", state: "unavailable" }),
  );
  expect(calls).toBe(0);
  expect(() => service.verifyProjections()).toThrow();
  supported = true;
  expect(() => service.verifyProjections(AbortSignal.abort())).toThrow();
  expect(calls).toBe(0);
  await expect(service.verifyProjections()).rejects.toBe(failure);
  await expect(service.verifyProjections()).rejects.toBe(failure);
  expect(calls).toBe(2);
  expect(errors).toEqual([failure, failure]);
});

test("settings diagnostics and actor diagnostics share the same native verification flight", async () => {
  // The native flight stamps provenance onto the report it resolves; keep that off the shared fixture.
  const flight: ProjectionReport = structuredClone(report);
  const gate = Promise.withResolvers<ProjectionReport>();
  const native = installNativeShell().answer("verify_projections", () => gate.promise);
  const service = new HostDiagnosticsService(
    { requestReport, supported: () => true, verify: verifyProjectionReport },
    () => {},
  );
  try {
    const origin = causalActor("user");
    const settings = verifyProjectionReport(origin),
      actor = service.verifyProjections(undefined, "plugin:diagnostics");
    await Promise.resolve();
    expect(native.calls.map((call) => call.command)).toEqual(["verify_projections"]);
    gate.resolve(flight);
    // The report crosses the bridge as JSON, so settings holds a copy of the
    // native answer, stamped with its origin, rather than the object itself.
    expect(await settings).toEqual(flight);
    expect(eventCause(await settings)).toEqual(actorCause(origin));
    expect(await actor).toMatchObject({ onlyLiveRows: 2, onlyReplayedRows: 4 });
    expect(eventCause(await actor)).toEqual(actorCause(origin));
  } finally {
    gate.resolve(flight);
    await gate.promise;
    native.restore();
  }
});
