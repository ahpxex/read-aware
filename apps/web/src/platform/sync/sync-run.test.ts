import { describe, expect, test } from "bun:test";
import { freshProgress, type SyncCycleOutcome, type SyncCycleProgress } from "./sync-engine";
import { RUN_WAITS_MS, SyncRun } from "./sync-run";

const outcome = (patch: Partial<SyncCycleOutcome> = {}): SyncCycleOutcome => ({
  pushed: 0,
  pulled: 0,
  received: 0,
  blobs: 0,
  verified: 0,
  backfilled: 0,
  backfillRemaining: 0,
  moreBlobs: false,
  blobsFailed: 0,
  bootstrapped: false,
  ...patch,
});
const progress = (patch: Partial<SyncCycleProgress>): SyncCycleProgress => ({ ...freshProgress(), ...patch });
const files = (attempted: number, uploaded = attempted, failed = 0) =>
  progress({ phase: "blobs", blobsDone: attempted, blobsTotal: 8, blobsUploaded: uploaded, blobsFailed: failed });
const count = ({ blobsDone, blobsTotal }: SyncCycleProgress) => `${blobsDone}/${blobsTotal}`;

describe("the files of a queue, counted through all its rounds", () => {
  test("the count goes on where the last round left it", () => {
    const run = new SyncRun();
    expect(count(run.show(files(0), 20))).toBe("0/20");
    expect(count(run.show(files(8), 20))).toBe("8/20");
    expect(run.ended(outcome({ blobs: 8, moreBlobs: true }))).toBe("again");
    expect(count(run.show(files(0), 12))).toBe("8/20");
    expect(count(run.show(files(3), 12))).toBe("11/20");
  });

  test("a file that failed is still to go; one refused for good is not", () => {
    const run = new SyncRun();
    // Six attempted: four sent, one refused, one back in the queue.
    expect(count(run.show(files(6, 4, 1), 20))).toBe("5/20");
    run.show(files(8, 6, 1), 20);
    run.ended(outcome({ blobs: 6, moreBlobs: true, blobsFailed: 1 }));
    expect(count(run.show(files(0), 13))).toBe("7/20");
    expect(run.totals.blobs).toBe(6);
  });

  test("books imported meanwhile lengthen the queue", () => {
    const run = new SyncRun();
    run.show(files(8), 20);
    run.ended(outcome({ blobs: 8, moreBlobs: true }));
    expect(count(run.show(files(0), 15))).toBe("8/23");
  });

  test("without a reading of the outbox, the round's own batch is what is known", () => {
    expect(count(new SyncRun().show(files(2), null))).toBe("2/8");
  });
});

describe("what follows a round", () => {
  test("nothing, once the queue is empty", () => {
    expect(new SyncRun().ended(outcome({ blobs: 3 }))).toBe("done");
  });

  test("a wait that grows while nothing gets across, and starts over when something does", () => {
    const run = new SyncRun();
    run.show(files(8), 20);
    run.ended(outcome({ blobs: 8, moreBlobs: true }));
    run.show(files(0), 12);
    expect(run.failed("sync/rate-limited")).toEqual({ waitMs: RUN_WAITS_MS[0] });
    expect(run.failed("sync/rate-limited")).toEqual({ waitMs: RUN_WAITS_MS[1] });
    run.show(files(1), 12);
    expect(run.failed("sync/network")).toEqual({ waitMs: RUN_WAITS_MS[0] });
    for (const waitMs of RUN_WAITS_MS.slice(1)) expect(run.failed("sync/server")).toEqual({ waitMs });
    expect(run.failed("sync/server")).toBe("done");
  });

  test("no wait before anything has worked, however many files were tried", () => {
    const run = new SyncRun();
    run.show(files(8, 0, 8), 8);
    expect(run.failed("sync/server")).toBe("done");
    expect(new SyncRun().ended(outcome({ blobsFailed: 3 }))).toBe("done");
  });

  test("no wait for a refusal that time does not lift", () => {
    const run = new SyncRun();
    run.show(files(8), 20);
    for (const code of ["sync/unauthorized", "sync/transport-mismatch", null]) expect(run.failed(code)).toBe("done");
  });

  test("the waits outlast a provider's half-hour window", () => {
    expect(RUN_WAITS_MS.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThan(30 * 60_000);
  });
});

test("a file refused for its size is told when the run is over; a full server only while it is full", () => {
  const run = new SyncRun();
  run.ended(outcome({ blobs: 7, moreBlobs: true, uploadErrorCode: "sync/file-too-large" }));
  run.ended(outcome({ blobs: 7, moreBlobs: true, uploadErrorCode: "sync/quota" }));
  expect(run.uploadErrorCode(outcome({ uploadErrorCode: "sync/quota" }))).toBe("sync/quota");
  expect(run.uploadErrorCode(outcome())).toBe("sync/file-too-large");
  const full = new SyncRun();
  full.ended(outcome({ blobs: 7, moreBlobs: true, uploadErrorCode: "sync/quota" }));
  expect(full.uploadErrorCode(outcome())).toBeNull();
});

test("what a failed round moved counts too", () => {
  const run = new SyncRun();
  run.show(progress({ pulled: 9, received: 5, pushed: 2, blobsDone: 3, blobsUploaded: 2, blobsFailed: 1 }), 3);
  run.failed("sync/server");
  run.ended(outcome({ pulled: 4, received: 3, pushed: 1, blobs: 1 }));
  expect(run.totals).toEqual({ pulled: 8, pushed: 3, blobs: 3, backfilled: 0 });
});
