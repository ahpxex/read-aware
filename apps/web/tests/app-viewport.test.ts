import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";

test("the app's viewport cannot be pinch- or double-tap-zoomed, and still extends under the notch", () => {
  // With user scaling allowed, an iOS pinch or double tap magnified the whole
  // app like a web page (3b2e3de6). WKWebView honours these limits.
  const html = readFileSync(join(import.meta.dir, "../index.html"), "utf8");
  const metas = new JSDOM(html).window.document.querySelectorAll<HTMLMetaElement>("meta[name=viewport]");
  expect(metas).toHaveLength(1);
  const settings = new Map(
    metas[0].content.split(",").map((entry) => {
      const [key, value] = entry.split("=").map((part) => part.trim());
      return [key, value] as const;
    }),
  );
  expect(settings.get("user-scalable")).toBe("no");
  expect(settings.get("minimum-scale")).toBe("1");
  expect(settings.get("maximum-scale")).toBe("1");
  expect(settings.get("initial-scale")).toBe("1");
  expect(settings.get("viewport-fit")).toBe("cover");
});
