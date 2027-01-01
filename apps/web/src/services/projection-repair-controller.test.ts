import { expect, test } from "bun:test";
import { AppError, type ProjectionVerification } from "@read-aware/core";
import { ProjectionRepairController } from "./projection-repair-controller";

const report: ProjectionVerification = {
  scope: "event-projections",
  checkedAt: "2026-09-12",
  consistent: false,
  eventsReplayed: 4,
  driftedTables: 1,
  onlyLiveRows: 1,
  onlyReplayedRows: 2,
};
function setup(verify = async () => report) {
  let repairs = 0;
  const native = Promise.withResolvers<void>();
  const errors: unknown[] = [];
  const controller = new ProjectionRepairController(
    verify,
    async () => {
      repairs++;
      await native.promise;
    },
    (error) => errors.push(error),
  );
  return { controller, native, errors, repairs: () => repairs };
}

test("the differences are shown first; only confirming repairs, and leaving cannot hide the result", async () => {
  const f = setup();
  await f.controller.open();
  expect(f.controller.snapshot()).toEqual({ step: "preview", report });
  expect(f.repairs()).toBe(0);
  const run = f.controller.confirm();
  expect(f.controller.snapshot()?.step).toBe("working");
  f.controller.close();
  expect(f.controller.snapshot()?.step).toBe("working");
  f.native.resolve();
  await run;
  expect(f.repairs()).toBe(1);
  f.controller.close();
  expect(f.controller.snapshot()?.step).toBe("done");
  await expect(f.controller.open()).rejects.toMatchObject({ code: "ui/unavailable" });
});

test("a check left before it ended shows nothing later and repairs nothing", async () => {
  const pending = Promise.withResolvers<ProjectionVerification>();
  const f = setup(() => pending.promise);
  const check = f.controller.open();
  f.controller.close();
  pending.resolve(report);
  await check;
  await f.controller.confirm();
  expect(f.controller.snapshot()).toBeNull();
  expect(f.repairs()).toBe(0);
});

test("an incomplete history refuses the check, and a failed repair never reads as done", async () => {
  const error = new AppError("sync/log-incomplete", "raw detail");
  const incomplete = setup(async () => {
    throw error;
  });
  await incomplete.controller.open();
  expect(incomplete.controller.snapshot()).toEqual({ step: "failed", error });
  await incomplete.controller.confirm();
  expect(incomplete.repairs()).toBe(0);

  const f = setup();
  await f.controller.open();
  const run = f.controller.confirm();
  f.native.reject(error);
  await run;
  expect(f.controller.snapshot()).toEqual({ step: "failed", error });
  expect(f.errors).toEqual([error]);
  f.controller.close();
  expect(f.controller.snapshot()).toBeNull();
});

test("a healthy library is never rebuilt", async () => {
  const f = setup(async () => ({
    ...report,
    consistent: true,
    driftedTables: 0,
    onlyLiveRows: 0,
    onlyReplayedRows: 0,
  }));
  await f.controller.open();
  await f.controller.confirm();
  expect(f.repairs()).toBe(0);
});
