/**
 * Crashing an isolated instance: the app process is killed outright
 * (SIGKILL), with no quit hook, no flushed writes and no last request, as a
 * power cut, an out-of-memory kill or a force quit leaves it. Understudy only
 * quits apps the way a user does (`close`, `restart`), so the process is
 * killed here by the pid of the instance this test launched, and the
 * instance is brought back on the same profile with `restart()`, which finds
 * the process gone and starts the app again.
 */
import { realpathSync } from "node:fs";
import { isRunning, type LaunchedApp } from "@ahpx/understudy";
import { APP_BINARY } from "./readaware";

/** Kills the app of `app` without letting it quit, and waits until it is gone. */
export async function crash(app: LaunchedApp): Promise<void> {
  const { pid } = app.session;
  // Only ever the e2e build this harness launched, in this instance's profile.
  if (!app.session.isolated || app.session.root !== app.profile.root) {
    throw new Error(`pid ${pid} is not the isolated instance of ${app.profile.root}; refusing to kill it`);
  }
  const command = await processCommand(pid);
  if (!command.startsWith(realpathSync.native(APP_BINARY))) {
    throw new Error(`pid ${pid} runs ${command}, not the e2e app; refusing to kill it`);
  }
  process.kill(pid, "SIGKILL");
  const deadline = Date.now() + 10_000;
  while (isRunning(pid)) {
    if (Date.now() > deadline) throw new Error(`pid ${pid} did not exit after SIGKILL`);
    await Bun.sleep(20);
  }
}

/** Kills the app and starts it again on the same profile; drive the instance this returns. */
export async function crashAndRelaunch(app: LaunchedApp): Promise<LaunchedApp> {
  await crash(app);
  return app.restart();
}

/** The command line `pid` runs, or on Windows, where `ps` has no equal, its executable. */
async function processCommand(pid: number): Promise<string> {
  const command =
    process.platform === "win32"
      ? ["powershell", "-NoProfile", "-Command", `(Get-Process -Id ${pid}).Path`]
      : ["ps", "-o", "command=", "-p", String(pid)];
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  const [stdout] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return stdout.trim();
}
