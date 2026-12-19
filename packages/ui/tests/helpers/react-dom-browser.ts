// Preloaded by bunfig.toml before any test file runs.
//
// react-dom decides at module load whether the page supports the `input`
// event. Loaded without a `window`, it falls back to the IE9 channel: it calls
// `attachEvent("onpropertychange")` on the focused field, which jsdom lacks, and
// keeps that field in module state. `bun test` shares one module registry across
// every file in the process, so that state leaked between suites, and whether a
// suite could type into a field depended on which files ran before it (macOS and
// Linux order them differently).
//
// Loading react-dom/client here, with a throwaway jsdom window installed, makes
// every suite use the native `input` channel that browsers use. The window is
// removed again, so suites without a DOM still see none; each React suite
// installs its own jsdom window as before.
import { JSDOM } from "jsdom";

const { window } = new JSDOM("<!doctype html>");
const installed = ["window", "document", "navigator"] as const;
const saved = installed.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: window });
Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: window.document });
Object.defineProperty(globalThis, "navigator", { configurable: true, writable: true, value: window.navigator });
try {
  await import("react-dom/client");
} finally {
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  window.close();
}
