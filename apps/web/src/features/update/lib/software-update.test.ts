import { afterEach, beforeEach, expect, test } from "bun:test";
import { AppError } from "@read-aware/core";
import { invokeWithTimeout } from "./software-update";

// The shell's IPC entry point; a command's handler decides how (or whether) it answers.
let handlers: Record<string, () => Promise<unknown>> = {};
let saved: PropertyDescriptor | undefined;
beforeEach(() => {
  handlers = {};
  saved = Object.getOwnPropertyDescriptor(globalThis, "window");
  const window = {
    setTimeout,
    clearTimeout,
    __TAURI_INTERNALS__: { invoke: (command: string) => handlers[command]() },
  };
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: window });
});
afterEach(() => {
  if (saved) Object.defineProperty(globalThis, "window", saved);
  else Reflect.deleteProperty(globalThis, "window");
});

test("an update command whose answer never comes rejects with ui/timeout after the bound", async () => {
  // A panicked Android command never resolves its invoke; the About panel sat
  // on "checking" forever (bc37efbf).
  handlers.android_update_check = () => new Promise(() => {});
  const started = performance.now();
  const failure = await invokeWithTimeout("android_update_check", 50).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(AppError);
  expect((failure as AppError).code).toBe("ui/timeout");
  expect(performance.now() - started).toBeGreaterThanOrEqual(45);
});

test("a command that answers in time resolves with its answer, and one that fails keeps its own error", async () => {
  handlers.android_update_check = async () => ({ currentVersion: "0.9.0", version: "1.0.0" });
  expect(await invokeWithTimeout("android_update_check", 50)).toEqual({ currentVersion: "0.9.0", version: "1.0.0" });

  handlers.android_update_install = async () => {
    throw { code: "update/download-failed", message: "connection reset" };
  };
  const failure = await invokeWithTimeout("android_update_install", 50).catch((error: unknown) => error);
  expect((failure as AppError).code).toBe("update/download-failed");
});
