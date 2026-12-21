import { afterEach, beforeEach, expect, test } from "bun:test";
import { AppError } from "@read-aware/core";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { invokeWithTimeout } from "./software-update";

let native: NativeShell;
beforeEach(() => {
  native = installNativeShell();
});
afterEach(() => native.restore());

test("an update command whose answer never comes rejects with ui/timeout after the bound", async () => {
  // A panicked Android command never resolves its invoke; the About panel sat
  // on "checking" forever (bc37efbf).
  native.answer("android_update_check", () => new Promise(() => {}));
  const started = performance.now();
  const failure = await invokeWithTimeout("android_update_check", 50).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(AppError);
  expect((failure as AppError).code).toBe("ui/timeout");
  expect(performance.now() - started).toBeGreaterThanOrEqual(45);
});

test("a command that answers in time resolves with its answer, and one that fails keeps its own error", async () => {
  native.answer("android_update_check", { currentVersion: "0.9.0", version: "1.0.0" });
  expect(await invokeWithTimeout("android_update_check", 50)).toEqual({ currentVersion: "0.9.0", version: "1.0.0" });

  native.fail("android_update_install", "update/network", "Download Android update: connection reset");
  const failure = await invokeWithTimeout("android_update_install", 50).catch((error: unknown) => error);
  expect((failure as AppError).code).toBe("update/network");
});
