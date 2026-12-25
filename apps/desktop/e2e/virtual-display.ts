/**
 * The screen of the apps on a Linux machine that has none, such as a CI
 * runner. Each test process starts its own: programs on one X display share
 * the PRIMARY selection, so words selected in one app deselect those of every
 * other, and test files that run side by side would take each other's.
 */

/** Room for the app's largest viewport and its window's frame. */
const SCREEN = "1600x1000x24";
const START_TIMEOUT_MS = 10_000;

let display: Promise<Record<string, string>> | undefined;

/** The environment that puts an app on this process's display; empty where the system has a screen. */
export function virtualDisplay(): Promise<Record<string, string>> {
  if (process.platform !== "linux" || process.env.DISPLAY || process.env.WAYLAND_DISPLAY) return Promise.resolve({});
  // One for all of the process's apps, which outlives each: a restarted app comes back to it.
  display ??= start();
  return display;
}

async function start(): Promise<Record<string, string>> {
  if (!Bun.which("Xvfb")) throw new Error("This machine has no display: install Xvfb to run the app on a virtual one.");
  // Xvfb picks a free number and prints it once it takes connections. The
  // kernel ends it with this process, however that ends (setpriv, util-linux).
  const server = Bun.spawn(
    ["setpriv", "--pdeathsig", "TERM", "Xvfb", "-displayfd", "1", "-screen", "0", SCREEN, "-nolisten", "tcp"],
    { stdin: "ignore", stdout: "pipe", stderr: "ignore" },
  );
  server.unref();
  const timer = setTimeout(() => server.kill(), START_TIMEOUT_MS);
  const output = server.stdout.getReader();
  const decoder = new TextDecoder();
  let printed = "";
  while (!printed.includes("\n")) {
    const { done, value } = await output.read();
    if (done) throw new Error("Xvfb did not start");
    printed += decoder.decode(value, { stream: true });
  }
  clearTimeout(timer);
  output.releaseLock();
  return { DISPLAY: `:${printed.trim()}`, GDK_BACKEND: "x11" };
}
