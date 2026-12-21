import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { installNativeShell } from "@tests/helpers/native-shell";
import { syncAndroidSafeArea } from "./safe-area";

test("on Android the web layer asks the shell for the system-bar insets, and nowhere else", async () => {
  // Android's WebView never surfaces the status bar through env(safe-area-inset-*),
  // so without the shell's insets the reader header sat under the status bar,
  // out of reach of touches (c5acc713). A freshly loaded document starts at the
  // CSS defaults, so the app asks once at boot.
  const dom = new JSDOM("", { url: "http://localhost" });
  const globals = { window: dom.window, navigator: dom.window.navigator };
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const native = installNativeShell().answer("sync_safe_area", null);
  const calls = () => native.calls.map((call) => call.command);
  const userAgent = (value: string) =>
    Object.defineProperty(dom.window.navigator, "userAgent", { configurable: true, value });
  try {
    userAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15");
    syncAndroidSafeArea();
    userAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15");
    syncAndroidSafeArea();
    await Promise.resolve();
    expect(calls()).toEqual([]);

    userAgent("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36");
    syncAndroidSafeArea();
    await Promise.resolve();
    expect(calls()).toEqual(["sync_safe_area"]);
  } finally {
    native.restore();
    for (const [key, descriptor] of saved)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    dom.window.close();
  }
});
