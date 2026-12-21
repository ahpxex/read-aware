import { expect, test } from "bun:test";
import { readerRecoveryAction } from "./reader-failure";

test("reader recovery offers a corrective action instead of retrying unchanged failures", () => {
  expect(readerRecoveryAction({ kind: "file-missing", reason: "unreachable" })).toBe("retry");
  for (const reason of ["no-sync", "not-on-relay", "misdirected", "undecodable"] as const) {
    expect(readerRecoveryAction({ kind: "file-missing", reason })).toBe("import");
  }
  expect(readerRecoveryAction({ kind: "file-missing", reason: "unauthenticated" })).toBe("account");
  expect(readerRecoveryAction({ kind: "generic", message: "Invalid file", retryable: false })).toBeNull();
  expect(readerRecoveryAction({ kind: "generic", message: "Unknown failure" })).toBeNull();
  expect(readerRecoveryAction({ kind: "generic", message: "Busy", retryable: true })).toBe("retry");
});
