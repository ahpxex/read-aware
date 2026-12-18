/**
 * Owner of one instance started by `understudy launch`, which runs this module
 * in a detached process. It prepares and launches through the project config,
 * reports the session file as one JSON line on stdout (or the failure), and
 * then outlives the CLI: once the app exits, through `understudy close` or
 * otherwise, it removes the profile. What `prepare` started keeps running
 * while other launched instances of the app still use it, and stops after the
 * last.
 *
 *   supervisor.ts <config file> <{ viewport?, args }>
 */
import { loadConfig, PREPARED_ENV, type Prepared } from "./config";
import { closeIsolated, isRunning, type LaunchedApp, liveProfiles, type Viewport } from "./launch";

export type Handshake = { session: string } | { error: string };

const [configPath, request] = process.argv.slice(2);
const options = JSON.parse(request ?? "{}") as { viewport?: Viewport; args?: string[] };

let app: LaunchedApp;
let prepared: Prepared | undefined;
try {
  const { config, path } = await loadConfig(configPath);
  if (!config.launch) throw new Error(`${path} defines no launch`);
  prepared = await config.prepare?.(() => {});
  process.env[PREPARED_ENV] = "1";
  app = await config.launch({ viewport: options.viewport, args: options.args ?? [] });
  report({ session: app.profile.sessionFile });
} catch (error) {
  report({ error: error instanceof Error ? error.message : String(error) });
  await prepared?.stop?.();
  process.exit(1);
}

// Nothing reads stdout or stderr after the handshake.
const { pid, identifier } = app.session;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.once(signal, () => {
    void closeIsolated(app.profile.root, { pid })
      .catch(() => {
        // Nothing reads this process's output any more; exiting is all that is left to do.
      })
      .finally(() => process.exit(0));
  });
}
while (isRunning(pid)) await Bun.sleep(250);
// The app quit on its own or `understudy close` already cleaned up; this
// removes what is left of the profile either way.
await closeIsolated(app.profile.root, { pid });
if (prepared?.stop) {
  while (liveProfiles(identifier).length > 0) await Bun.sleep(1_000);
  await prepared.stop();
}
process.exit(0);

function report(handshake: Handshake): void {
  process.stdout.write(`${JSON.stringify(handshake)}\n`);
}
