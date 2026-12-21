import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { installNativeShell } from "@tests/helpers/native-shell";
import { claimBackRequest, registerBackInterceptor, sendAppToBackground } from "./back-navigation";

function backRequest(): Event {
  const event = new Event("ra-back-request", { cancelable: true });
  claimBackRequest(event);
  return event;
}

test("interceptors are offered a back request newest first, and the first to claim it consumes it", () => {
  const offered: string[] = [];
  const interceptor = (name: string, claims: () => boolean) => () => {
    offered.push(name);
    return claims();
  };
  let sheetOpen = true;
  const removeMode = registerBackInterceptor(interceptor("mode", () => true));
  const removeSheet = registerBackInterceptor(
    interceptor("sheet", () => {
      const claimed = sheetOpen;
      sheetOpen = false;
      return claimed;
    }),
  );
  try {
    expect(backRequest().defaultPrevented).toBe(true);
    expect(offered).toEqual(["sheet"]);
    // The sheet has closed and lets the next press through to the layer below.
    expect(backRequest().defaultPrevented).toBe(true);
    expect(offered).toEqual(["sheet", "sheet", "mode"]);

    removeMode();
    offered.length = 0;
    expect(backRequest().defaultPrevented).toBe(false);
    expect(offered).toEqual(["sheet"]);

    // A request something before it already handled is not offered at all.
    offered.length = 0;
    const handled = new Event("ra-back-request", { cancelable: true });
    handled.preventDefault();
    claimBackRequest(handled);
    expect(offered).toEqual([]);
  } finally {
    removeMode();
    removeSheet();
  }
});

test("at the shelf root back moves the Android task to the background, keeping the process", async () => {
  const dom = new JSDOM("", { url: "http://localhost" });
  const globals = { window: dom.window, navigator: dom.window.navigator };
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const native = installNativeShell().answer("move_task_to_back", null);
  const calls = () => native.calls.map((call) => call.command);
  const userAgent = (value: string) =>
    Object.defineProperty(dom.window.navigator, "userAgent", { configurable: true, value });
  try {
    userAgent("Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36");
    sendAppToBackground();
    await Promise.resolve();
    expect(calls()).toEqual(["move_task_to_back"]);

    userAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15");
    sendAppToBackground();
    await Promise.resolve();
    expect(calls()).toEqual(["move_task_to_back"]);
  } finally {
    native.restore();
    for (const [key, descriptor] of saved)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    dom.window.close();
  }
});
