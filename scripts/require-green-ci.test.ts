import { expect, test } from "bun:test";
import { type CiRun, verdict } from "./require-green-ci";

const MINUTE = 60_000;
const run = (status: string, conclusion: string | null, created_at = "2026-12-23T01:00:00Z"): CiRun => ({
  status,
  conclusion,
  created_at,
  html_url: `https://github.com/ahpxex/read-aware/actions/runs/${status}-${conclusion}`,
});

test("a commit ci passed on is released", () => {
  const passed = run("completed", "success");
  expect(verdict([passed], 0)).toEqual({ kind: "passed", run: passed });
});

test.each(["failure", "cancelled", "timed_out", "startup_failure", "skipped", "neutral", null])(
  "a commit whose ci ended with %p is refused",
  (conclusion) => {
    expect(verdict([run("completed", conclusion)], 0).kind).toBe("refused");
  },
);

test("the latest run decides, whatever order GitHub lists them in", () => {
  const older = run("completed", "success", "2026-12-23T01:00:00Z");
  const newer = run("completed", "failure", "2026-12-23T02:00:00Z");
  expect(verdict([older, newer], 0).kind).toBe("refused");
  expect(verdict([newer, older], 0).kind).toBe("refused");
  const fixed = run("completed", "success", "2026-12-23T03:00:00Z");
  expect(verdict([older, fixed, newer], 0).kind).toBe("passed");
});

test("a run still going is waited for, and refused once it has taken longer than ci can", () => {
  for (const status of ["queued", "in_progress", "waiting"]) {
    expect(verdict([run(status, null)], 120 * MINUTE - 1).kind).toBe("wait");
    expect(verdict([run(status, null)], 120 * MINUTE).kind).toBe("refused");
  }
});

test("a commit ci never ran on is waited for as long as a push takes to start it, then refused", () => {
  expect(verdict([], 10 * MINUTE - 1).kind).toBe("wait");
  expect(verdict([], 10 * MINUTE).kind).toBe("refused");
});
