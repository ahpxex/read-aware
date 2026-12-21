import { afterEach, expect, test } from "bun:test";
import { installNativeShell } from "@tests/helpers/native-shell";
import { hostShell } from "./environment";

const previous = new Map<string, PropertyDescriptor | undefined>();

function setGlobal(name: string, value: unknown) {
  if (!previous.has(name)) previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

function shell(tauri: boolean, userAgent: string, platform = "", maxTouchPoints = 0) {
  setGlobal("window", {});
  setGlobal("navigator", { userAgent, platform, maxTouchPoints });
  // In the desktop and mobile shells the native bridge is there; the test makes no call through it.
  const native = tauri ? installNativeShell() : undefined;
  try {
    return hostShell();
  } finally {
    native?.restore();
  }
}

afterEach(() => {
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  previous.clear();
});

test("a phone reports the mobile shell on its own OS, not a desktop", () => {
  expect(shell(true, "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36", "Linux aarch64")).toEqual({
    runtime: "mobile",
    platform: "android",
  });
  expect(shell(true, "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15", "iPhone")).toEqual({
    runtime: "mobile",
    platform: "ios",
  });
  // iPadOS reports itself as a Mac with a touchscreen.
  expect(shell(true, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", "MacIntel", 5)).toEqual({
    runtime: "mobile",
    platform: "ios",
  });
});

test("desktops and the browser preview keep their existing values", () => {
  expect(shell(true, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", "MacIntel")).toEqual({
    runtime: "desktop",
    platform: "macos",
  });
  expect(shell(true, "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Win32")).toEqual({
    runtime: "desktop",
    platform: "windows",
  });
  expect(shell(true, "Mozilla/5.0 (X11; Linux x86_64)", "Linux x86_64")).toEqual({
    runtime: "desktop",
    platform: "linux",
  });
  expect(shell(false, "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36", "Linux aarch64")).toEqual({
    runtime: "preview",
    platform: "android",
  });
  expect(shell(false, "SomeBrowser/1.0", "")).toEqual({ runtime: "preview", platform: "unknown" });
});
