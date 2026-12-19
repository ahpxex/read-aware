/**
 * ReadAware's harness for Understudy: how to build the e2e app, serve its
 * frontend, seed a profile with books and tell when the app is ready.
 * `understudy.config.ts` hands these to the runner and the CLI; test files
 * launch through `launchReadAware`.
 *
 * The e2e build runs under its own identity (src-tauri/tauri.e2e.conf.json),
 * compiled in as the acceptance identity, the only one that accepts isolated
 * launches.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type LaunchedApp,
  launch,
  PREPARED_ENV,
  type Prepared,
  type ReadyCheck,
  type Viewport,
} from "@ahpx/understudy";

export const REPO_ROOT = resolve(import.meta.dir, "../../..");
const DESKTOP = join(REPO_ROOT, "apps/desktop");
const WEB = join(REPO_ROOT, "apps/web");
const E2E_CONFIG = join(DESKTOP, "src-tauri/tauri.e2e.conf.json");
const EXE = process.platform === "win32" ? ".exe" : "";
/** Cargo profile of the e2e build: its own output directory beside `bun run dev`'s. */
const PROFILE = "e2e";
const APP_BINARY = join(REPO_ROOT, "target", PROFILE, `read-aware-desktop${EXE}`);
const RA_BINARY = join(REPO_ROOT, "target", PROFILE, `ra${EXE}`);

/**
 * Where the e2e frontend finds the first-party sync relay: `LocalRelay`
 * (local-relay.ts) listens here, beside the frontend's own fixed port.
 */
export const E2E_RELAY_ORIGIN = "http://127.0.0.1:8796";

/** The identity `bun run dev` runs under. */
export const DEV_IDENTIFIER = "com.readaware.app.dev";
/** The identity of the e2e build. */
export const E2E_IDENTIFIER = (JSON.parse(readFileSync(E2E_CONFIG, "utf8")) as { identifier: string }).identifier;

/** Builds the plugins, the reader engine and both binaries, and serves the frontend. */
export async function prepare(log: (line: string) => void = () => {}): Promise<Prepared> {
  log("Building the bundled plugins and the reader engine…");
  await run([process.execPath, "run", "--filter", "@read-aware/desktop", "prepare:plugins"], REPO_ROOT);
  await run([process.execPath, "scripts/build-foliate.ts"], WEB);
  log(`Building the desktop app and \`ra\` (cargo profile ${PROFILE})…`);
  await run(
    [
      "cargo",
      "build",
      "--profile",
      PROFILE,
      "-p",
      "read-aware-desktop",
      "-p",
      "read-aware-cli",
      "--features",
      "read-aware-desktop/understudy",
    ],
    REPO_ROOT,
    {
      // The identity is compiled in; the config merges over tauri.conf.json.
      READAWARE_ACCEPTANCE_IDENTITY: E2E_IDENTIFIER,
      TAURI_CONFIG: readFileSync(E2E_CONFIG, "utf8"),
    },
  );
  return serveFrontend(log);
}

let preparing: Promise<Prepared> | undefined;

/** Runs `prepare` unless the runner already did; once per process. */
function prepareOnce(): Promise<Prepared> {
  if (process.env[PREPARED_ENV] === "1") return Promise.resolve({});
  preparing ??= prepare();
  return preparing;
}

export interface ReadAwareLaunchOptions {
  /** Book files imported with `ra import` before the app starts. */
  library?: string[];
  viewport?: Viewport;
  /** Leave the profile (data, `app.log`) behind on close; see `KEEP_PROFILES_ENV`. */
  keepProfile?: boolean;
  /** The system language the app starts under; English unless a test asks for another. */
  locale?: string;
}

/**
 * Set to `1` to keep every instance's profile, its `app.log` included, after
 * the instance closes. CI sets it and uploads the profiles when a run fails.
 */
export const KEEP_PROFILES_ENV = "READAWARE_E2E_KEEP_PROFILES";

/** Starts an isolated ReadAware with a throwaway library. */
export async function launchReadAware(options: ReadAwareLaunchOptions = {}): Promise<LaunchedApp> {
  await prepareOnce();
  return launch({
    binary: APP_BINARY,
    identifier: E2E_IDENTIFIER,
    viewport: options.viewport,
    keepProfile: options.keepProfile ?? process.env[KEEP_PROFILES_ENV] === "1",
    locale: options.locale ?? "en-US",
    seed: async (profile) => {
      if (!options.library?.length) return;
      await run([RA_BINARY, "--data-dir", profile.dataDir, "init"], REPO_ROOT);
      await run(
        [RA_BINARY, "--data-dir", profile.dataDir, "import", ...options.library.map((file) => resolve(file))],
        REPO_ROOT,
      );
    },
    ready: frontendMounted,
  });
}

/** The frontend has mounted and dismissed its boot splash. */
export const frontendMounted: ReadyCheck = async (app, timeout) => {
  await app.waitForFunction(
    () => (document.getElementById("root")?.childElementCount ?? 0) > 0 && !document.getElementById("ra-splash"),
    undefined,
    { timeout, interval: 25 },
  );
};

function frontendOrigin(): string {
  const config = JSON.parse(readFileSync(E2E_CONFIG, "utf8")) as { build: { devUrl: string } };
  return new URL(config.build.devUrl).origin;
}

async function frontendAnswers(origin: string): Promise<boolean> {
  try {
    const response = await fetch(origin, { signal: AbortSignal.timeout(2_000) });
    return response.ok && (await response.text()).includes("ra-splash");
  } catch {
    return false;
  }
}

/**
 * Serves apps/web on the e2e dev URL unless something already does. The
 * result stops the server only if this process started it.
 */
async function serveFrontend(log: (line: string) => void): Promise<Prepared> {
  const origin = frontendOrigin();
  if (await frontendAnswers(origin)) return {};
  log(`Serving the frontend on ${origin}…`);
  const vite = join(WEB, "node_modules/.bin/vite");
  const child = Bun.spawn([vite, "dev", "--port", new URL(origin).port, "--strictPort"], {
    cwd: WEB,
    // Takes precedence over apps/web/.env.development, which points at the
    // relay of `bun run dev`.
    env: { ...process.env, VITE_READAWARE_RELAY_URL: E2E_RELAY_ORIGIN },
    stdout: "ignore",
    stderr: "pipe",
  });
  const stderr = new Response(child.stderr).text();
  process.once("exit", () => child.kill());
  const deadline = Date.now() + 60_000;
  while (!(await frontendAnswers(origin))) {
    if (child.exitCode !== null) {
      // Another process may have taken the port first; its server works as well.
      if (await frontendAnswers(origin)) return {};
      throw new Error(`The frontend server exited (${child.exitCode}):\n${await stderr}`);
    }
    if (Date.now() > deadline) {
      child.kill();
      throw new Error(`The frontend did not start on ${origin}:\n${await stderr}`);
    }
    await Bun.sleep(100);
  }
  return { stop: () => child.kill() };
}

export async function run(command: string[], cwd: string, env: Record<string, string> = {}): Promise<void> {
  const child = Bun.spawn(command, { cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`${command.join(" ")} failed (${code}):\n${(stdout + stderr).slice(-8_000)}`);
}
