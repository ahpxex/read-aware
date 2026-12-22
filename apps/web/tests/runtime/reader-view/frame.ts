/**
 * The reader view suite's own page (`reader-view.html`), loaded by
 * `../reader-view-regressions.ts` into an iframe that is the reader's window.
 * It stands the native shell up before any app module loads, as the desktop
 * app's bridge is, then runs the tests for the device it is asked to be
 * (`?device=`): the reader reads its pointer and platform once per page.
 */
import { installNativeShell } from "@tests/helpers/native-shell";
import type { TestCase } from "./cases";

export type FrameReport = { done: boolean; results: { name: string; passed: boolean; details?: string }[] };

declare global {
  interface Window {
    __readerView?: FrameReport;
  }
}

const query = new URLSearchParams(location.search);
const device = query.get("device") ?? "desktop";
const only = query.get("only");
const report: FrameReport = { done: false, results: [] };
window.__readerView = report;

if (device !== "desktop") {
  const media = window.matchMedia.bind(window);
  const coarse = (text: string) => /pointer:\s*coarse/.test(text);
  window.matchMedia = (text) => {
    const list = media(text);
    if (coarse(text)) Object.defineProperty(list, "matches", { value: true });
    return list;
  };
}
if (device === "ios")
  Object.defineProperty(navigator, "userAgent", {
    value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
  });

async function run(): Promise<void> {
  const boot = installNativeShell();
  const { answerReader, closeReader } = await import("./reader");
  answerReader(boot);
  const { initI18n } = await import("@/i18n");
  await initI18n("en");
  await import("@/index.css");
  // Motion off unless a test is about it: pages turn at once.
  document.documentElement.dataset.motion = "reduced";
  const { CASES } = await import("./cases");
  const { finger } = await import("./input");
  boot.restore();

  for (const { name, run: test } of CASES[device] ?? ([] as TestCase[])) {
    if (only && !name.includes(only)) continue;
    const native = installNativeShell();
    answerReader(native);
    let failure: unknown;
    try {
      await test(native);
    } catch (error) {
      failure = error;
    }
    try {
      await finger.lift();
      await closeReader();
      native.restore();
    } catch (error) {
      failure ??= error;
    }
    report.results.push({
      name,
      passed: failure === undefined,
      details: failure === undefined ? undefined : failure instanceof Error ? failure.message : JSON.stringify(failure),
    });
  }
}

run()
  .catch((error: unknown) => {
    report.results.push({
      name: `${device}: the page started`,
      passed: false,
      details: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  })
  .finally(() => {
    report.done = true;
  });
