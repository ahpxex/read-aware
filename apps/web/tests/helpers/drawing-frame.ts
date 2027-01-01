/**
 * The page of a plugin's drawing, in a window of its own beside the frame the
 * app made for it: the app's real `drawing.js` runs there, then the plugin's
 * script, and what the two sides post reaches the other as it does between a
 * page and its frame. The policy of the frame, its origin and its layout are
 * the real app's (`apps/desktop/e2e/plugin-drawings.e2e.ts`).
 */
import { JSDOM } from "jsdom";
import type { AppDom } from "./app-dom";

const SCRIPT = new URL("../../../desktop/src-tauri/src/plugin_drawing/drawing.js", import.meta.url);

export type DrawingFrame = {
  document: Document;
  /** Runs `script` in the page. */
  run(script: string): void;
  close(): void;
};

/** Opens a page with `body` and the plugin's own `script` in `frame`. */
export async function openDrawing(
  app: AppDom,
  frame: HTMLIFrameElement,
  { body, script }: { body: string; script: string },
): Promise<DrawingFrame> {
  const page = new JSDOM(`<!doctype html><html><head></head><body>${body}</body></html>`, {
    runScripts: "outside-only",
  });
  const { window } = page;
  // jsdom lays nothing out, so there is no size to hear of.
  Object.assign(window, {
    ResizeObserver: class {
      observe() {}
    },
  });
  const host = {
    postMessage(data: unknown) {
      const event = new app.window.MessageEvent("message", { data: structuredClone(data) });
      Object.defineProperty(event, "source", { value: frame.contentWindow });
      app.window.dispatchEvent(event);
    },
  };
  Object.defineProperty(window, "parent", { configurable: true, value: host });
  const toPage = (data: unknown) => {
    const event = new window.MessageEvent("message", { data: structuredClone(data) });
    Object.defineProperty(event, "source", { value: host });
    window.dispatchEvent(event);
  };
  frame.contentWindow!.postMessage = toPage as Window["postMessage"];
  const run = (code: string) => {
    window.eval(code);
  };
  run(await Bun.file(SCRIPT).text());
  run(script);
  return { document: window.document, run, close: () => window.close() };
}
