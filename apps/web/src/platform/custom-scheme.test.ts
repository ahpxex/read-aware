import { afterEach, expect, test } from "bun:test";
import { pluginAssetUrl } from "../features/plugins/runtime/plugin-backend";
import { customSchemeBase, customSchemeUrl } from "./custom-scheme";

const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");

function onUserAgent(userAgent: string) {
  Object.defineProperty(globalThis, "navigator", { configurable: true, writable: true, value: { userAgent } });
}

afterEach(() => {
  if (original) Object.defineProperty(globalThis, "navigator", original);
  else Reflect.deleteProperty(globalThis, "navigator");
});

const ANDROID =
  "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/142.0";
const WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Edg/142.0";
const MACOS = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)";

test("Android and Windows webviews reach a custom scheme over http://<scheme>.localhost", () => {
  for (const userAgent of [ANDROID, WINDOWS]) {
    onUserAgent(userAgent);
    expect(customSchemeBase("raplugin")).toBe("http://raplugin.localhost/");
    expect(customSchemeUrl("rablob", "book/b1/abc/cover.jpg")).toBe("http://rablob.localhost/book/b1/abc/cover.jpg");
    // Every plugin's entry module resolves through this mapping; a bare
    // raplugin:// URL on Android left every plugin failing activation.
    expect(pluginAssetUrl("dictionary", "dist/main.js")).toBe("http://raplugin.localhost/dictionary/dist/main.js");
  }
});

test("macOS, iOS and Linux webviews address a custom scheme directly", () => {
  for (const userAgent of [MACOS, IPHONE, LINUX]) {
    onUserAgent(userAgent);
    expect(customSchemeBase("raplugin")).toBe("raplugin://localhost/");
    expect(pluginAssetUrl("dictionary", "dist/main.js")).toBe("raplugin://localhost/dictionary/dist/main.js");
  }
});

test("without a navigator the direct form is used", () => {
  Reflect.deleteProperty(globalThis, "navigator");
  expect(customSchemeBase("rablob")).toBe("rablob://localhost/");
});
