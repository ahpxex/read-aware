/**
 * Run the reader runtime regression suites (tests/runtime) in headless Chrome.
 *
 *   bun run test:runtime            # from apps/web
 *   bun run test:runtime reader-view zoom          # those suites alone
 *   bun run test:runtime reader-view --only=note   # reader view tests whose name contains it
 *   bun run test:runtime --without=messy-kinds,messy-books       # all the others
 *   bun run test:runtime messy-files --only=mobi   # random damaged files of one format
 *   bun run test:runtime typography-fuzz --cases=2000 --seed=7   # random pages, longer or again
 *   CHROME_PATH=/path/to/chrome bun run test:runtime
 *
 * Starts the web dev server on a free port, opens tests/runtime/index.html in a fresh
 * headless Chrome profile through the DevTools protocol, waits for the harness to publish
 * `window.__runtimeRegressions`, prints every result and exits non-zero on any failure.
 *
 * Chrome (Blink) is the scriptable parity run. The shipping macOS/iOS engine is WebKit, so
 * layout-sensitive changes still need the foreground Tauri run described in harness.ts.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import type { RuntimeReport } from "@tests/runtime/harness";
import { serveChromeInput } from "./chrome-input";
import { launchHeadlessChrome, settlesWithin, type HeadlessChrome } from "./headless-chrome";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TIMEOUT_MS = Number(process.env.RUNTIME_REGRESSION_TIMEOUT_MS ?? 600_000);
/**
 * How long the page may leave a progress check unanswered. Chrome answers an
 * evaluation only between tasks, so a test that never yields (a layout loop
 * that keeps the main thread busy) left the check, and the run, waiting
 * forever: the overall deadline was only looked at between checks.
 */
const RESPONSE_TIMEOUT_MS = Number(process.env.RUNTIME_REGRESSION_RESPONSE_TIMEOUT_MS ?? 60_000);

const NO_ANSWER = Symbol("no answer");

/** `promise`, or NO_ANSWER when it has not settled within `ms`. */
async function answerWithin<T>(promise: Promise<T>, ms: number): Promise<T | typeof NO_ANSWER> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<typeof NO_ANSWER>((resolve) => {
    timer = setTimeout(() => resolve(NO_ANSWER), ms);
  });
  try {
    return await Promise.race([promise, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

function printResults(report: RuntimeReport): number {
  for (const result of report.results) {
    console.log(`${result.passed ? "pass" : "FAIL"}  [${result.suite}] ${result.name}`);
    if (!result.passed && result.details) console.log(`      ${result.details.replaceAll("\n", "\n      ")}`);
  }
  const failed = report.results.filter((result) => !result.passed).length;
  console.log(`\n${report.results.length - failed} pass, ${failed} fail`);
  return failed;
}

async function main(): Promise<number> {
  const build = Bun.spawnSync([process.execPath, "scripts/build-foliate.ts"], {
    cwd: web,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (build.exitCode !== 0) return build.exitCode ?? 1;

  const server = await createServer({
    root: web,
    configFile: resolve(web, "vite.config.ts"),
    logLevel: "warn",
    server: { host: "127.0.0.1", port: 5190, strictPort: false, hmr: false },
  });
  let chrome: HeadlessChrome | undefined;
  try {
    await server.listen();
    const origin = server.resolvedUrls?.local[0];
    if (!origin) throw new Error("The dev server did not report a local URL");
    chrome = await launchHeadlessChrome();
    const devtools = chrome.devtools;
    const { sessionId } = await chrome.newPage();
    // The reader runs in a focused window. Older headless Chrome leaves the page
    // unfocused, and focus() inside it then fires no focus events at all; the
    // emulation keeps every Chrome the suites run on (CHROME_PATH) focused.
    await devtools.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
    await serveChromeInput(devtools, sessionId);
    const page = new URL("tests/runtime/index.html", origin);
    const suites = process.argv.slice(2).filter((argument) => !argument.startsWith("--"));
    if (suites.length > 0) page.searchParams.set("suite", suites.join(","));
    for (const option of ["without", "only", "cases", "seed"]) {
      const value = process.argv.find((argument) => argument.startsWith(`--${option}=`))?.split("=", 2)[1];
      if (value) page.searchParams.set(option, value);
    }
    const opened = await devtools.send<{ errorText?: string }>("Page.navigate", { url: page.href }, sessionId);
    if (opened.errorText) throw new Error(`The test page did not open: ${opened.errorText}`);

    const deadline = Date.now() + TIMEOUT_MS;
    let report: RuntimeReport | undefined;
    let arrived = false;
    while (Date.now() < deadline) {
      const answer = await answerWithin(
        devtools.send<{ result: { value: string } }>(
          "Runtime.evaluate",
          {
            expression: "JSON.stringify({ at: location.href, report: window.__runtimeRegressions ?? null })",
            returnByValue: true,
          },
          sessionId,
        ),
        Math.max(1, Math.min(RESPONSE_TIMEOUT_MS, deadline - Date.now())),
      );
      if (answer === NO_ANSWER) {
        // What finished before the page stopped answering.
        if (report) printResults(report);
        // The suite of the last answered check: the one that froze, or one
        // that started after it finished.
        const where = report?.running ? ` (last seen running the ${report.running} suite)` : "";
        throw new Error(
          `The test page stopped responding${where}: a progress check got no answer within ${RESPONSE_TIMEOUT_MS} ms`,
        );
      }
      const seen = JSON.parse(answer.result.value) as { at: string; report: RuntimeReport | null };
      if (!arrived && seen.at === page.href) {
        arrived = true;
        // On Linux a finger swiped to the right over the page is Chrome's own gesture for
        // going back, and it would leave the tests for the blank page they opened from.
        // The app's windows have no such gesture; with nothing behind it, neither does this.
        await devtools.send("Page.resetNavigationHistory", {}, sessionId);
      }
      if (arrived && seen.at !== page.href) {
        if (report) printResults(report);
        const where = report?.running ? ` during the ${report.running} suite` : "";
        throw new Error(`The test page was left for ${seen.at}${where}`);
      }
      report = seen.report ?? undefined;
      if (report?.done) break;
      await Bun.sleep(500);
    }
    if (!report?.done) {
      // What finished, and what was running, tell a test that hangs from a machine that is slow.
      if (report) printResults(report);
      const where = report?.running ? ` (still running the ${report.running} suite)` : "";
      throw new Error(`Runtime regressions did not finish within ${TIMEOUT_MS} ms${where}`);
    }
    const failed = printResults(report);
    if (report.error) console.error(`Harness failed: ${report.error}`);
    return failed === 0 && !report.error && report.results.length > 0 ? 0 : 1;
  } finally {
    await chrome?.close();
    if (!(await settlesWithin(server.close(), 10_000))) console.warn("The dev server did not close within 10 s");
  }
}

process.exit(await main());
