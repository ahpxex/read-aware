/**
 * The reader as a reader uses it: `FoliateReaderView` over the real engine
 * and real books, with only the native side answered. jsdom lays nothing out,
 * so pages, selections, hit tests and taps are checked here. The tests are in
 * `reader-view/`; each device they need is one page (`reader-view.html`) in an
 * iframe, whose window is the reader's.
 */
import type { FrameReport } from "./reader-view/frame";

type Result = { name: string; passed: boolean; details?: string };
type FrameWindow = Window & { __readerView?: FrameReport };

const DEVICES = [
  { device: "desktop", width: 1000, height: 700 },
  { device: "touch", width: 400, height: 760 },
  { device: "ios", width: 400, height: 760 },
];
/** The page and the whole app module graph behind it. */
const START_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 60_000;

/** `only`: run the tests whose name contains it. */
export async function runReaderViewRegressions(only: string | null): Promise<Result[]> {
  const results: Result[] = [];
  for (const { device, width, height } of DEVICES) {
    const frame = document.createElement("iframe");
    frame.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;border:0;background:#fff;z-index:1`;
    const url = new URL("reader-view.html", new URL("./", location.href));
    url.searchParams.set("device", device);
    if (only) url.searchParams.set("only", only);
    frame.src = url.href;
    document.body.append(frame);
    try {
      let seen = 0;
      let deadline = Date.now() + START_TIMEOUT_MS;
      for (;;) {
        const report = (frame.contentWindow as FrameWindow | null)?.__readerView;
        if (report && report.results.length > seen) {
          seen = report.results.length;
          deadline = Date.now() + TEST_TIMEOUT_MS;
        }
        if (report?.done || Date.now() > deadline) {
          results.push(...(report?.results ?? []));
          if (!report?.done)
            results.push({ name: `${device}: test ${seen + 1} finished`, passed: false, details: "It timed out" });
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      frame.remove();
    }
  }
  return results;
}
