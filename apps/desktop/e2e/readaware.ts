/**
 * ReadAware's harness for Understudy: how to build the e2e app with its
 * frontend inside, seed a profile with books and tell when the app is ready.
 * `understudy.config.ts` hands these to the runner and the CLI; test files
 * launch through `launchReadAware`.
 *
 * The e2e build runs under its own identity (src-tauri/tauri.e2e.conf.json),
 * compiled in as the acceptance identity, the only one that accepts isolated
 * launches.
 */
import { Database } from "bun:sqlite";
import { constants, cpSync, existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type LaunchedApp,
  launch,
  PREPARED_ENV,
  type Prepared,
  type Profile,
  type ReadyCheck,
  type Viewport,
} from "@ahpx/understudy";
import { standInForClipboard } from "./clipboard";
import { collectCoverage } from "./coverage";
import { failOnUnexpectedErrors } from "./unexpected-errors";
import { virtualDisplay } from "./virtual-display";

// `bun test` runs in UTC unless told a time zone, and the app in the machine's: for some hours of a
// day the two would name different days, months or years. The runner reads this first, before any
// test, and hands its environment on.
process.env.TZ ??= Intl.DateTimeFormat().resolvedOptions().timeZone;

export const REPO_ROOT = resolve(import.meta.dir, "../../..");
const DESKTOP = join(REPO_ROOT, "apps/desktop");
const WEB = join(REPO_ROOT, "apps/web");
const E2E_CONFIG = join(DESKTOP, "src-tauri/tauri.e2e.conf.json");
const EXE = process.platform === "win32" ? ".exe" : "";
/** Set to 1: build and run the app optimized like a release, for measuring (`sandbox up --optimized`). */
export const OPTIMIZED_ENV = "READAWARE_E2E_OPTIMIZED";
/**
 * Cargo profile of the e2e build: its own output directory beside `bun run
 * dev`'s. The optimized one is what plugin authors test on
 * (scripts/build-test-runtime.ts): the same app, compiled like a release.
 */
const cargoProfile = () => (process.env[OPTIMIZED_ENV] === "1" ? "test-runtime" : "e2e");
const binary = (name: string) => join(REPO_ROOT, "target", cargoProfile(), `${name}${EXE}`);
export const appBinary = () => binary("read-aware-desktop");
export const raBinary = () => binary("ra");

/**
 * Where the e2e frontend finds the first-party sync relay: `LocalRelay`
 * (local-relay.ts) listens here.
 */
export const E2E_RELAY_ORIGIN = "http://127.0.0.1:8796";

/** The identity `bun run dev` runs under. */
export const DEV_IDENTIFIER = "com.readaware.app.dev";
/** The identity of the e2e build. */
export const E2E_IDENTIFIER = (JSON.parse(readFileSync(E2E_CONFIG, "utf8")) as { identifier: string }).identifier;

/** The command a workspace's dependency installs, as Bun links it on each system. */
export function packageBin(workspace: string, name: string): string {
  return join(workspace, "node_modules/.bin", `${name}${EXE}`);
}

/**
 * Stops a command this harness started, with what it started in turn. On
 * Windows a linked command is a launcher whose child does the work, and
 * killing the launcher alone would leave that child holding its port.
 */
export async function stopTree(child: Bun.Subprocess): Promise<void> {
  if (child.exitCode !== null) return;
  if (process.platform === "win32") {
    await Bun.spawn(["taskkill", "/T", "/F", "/PID", String(child.pid)], { stdout: "ignore", stderr: "ignore" }).exited;
  } else {
    child.kill();
  }
  await child.exited;
}

/** Where tauri.e2e.conf.json takes the frontend from: apart from apps/web/dist, which release builds embed. */
const FRONTEND_DIST = join(REPO_ROOT, "target/e2e-frontend/dist");

/**
 * Builds the plugins, the reader engine and the frontend as a release bundles
 * them, for the e2e identity to embed, with its relay at `E2E_RELAY_ORIGIN`.
 */
export async function buildFrontend(): Promise<void> {
  await run([process.execPath, "run", "--filter", "@read-aware/desktop", "prepare:plugins"], REPO_ROOT);
  await run([process.execPath, "scripts/build-foliate.ts"], WEB);
  // The relay takes precedence over apps/web/.env.development, which Bun may
  // load and which points at the relay of `bun run dev`.
  await run([packageBin(WEB, "vite"), "build", `--outDir=${FRONTEND_DIST}`, "--emptyOutDir"], WEB, {
    VITE_READAWARE_RELAY_URL: E2E_RELAY_ORIGIN,
  });
}

/**
 * Builds the app the tests drive and `ra`. The frontend and the built-in
 * plugins are inside the binary (`tauri/custom-protocol`), as in a release:
 * the tests run the bundled code under the shipped Content-Security-Policy,
 * an instance loads it at once instead of module by module from a dev server,
 * and runs in two checkouts never meet on a port.
 */
export async function prepare(log: (line: string) => void = () => {}): Promise<Prepared> {
  log("Building the bundled plugins, the reader engine and the frontend…");
  await buildFrontend();
  log(`Building the desktop app and \`ra\` (cargo profile ${cargoProfile()})…`);
  await run(
    [
      "cargo",
      "build",
      "--profile",
      cargoProfile(),
      "-p",
      "read-aware-desktop",
      "-p",
      "read-aware-cli",
      "--features",
      "read-aware-desktop/understudy,tauri/custom-protocol",
    ],
    REPO_ROOT,
    {
      // The identity is compiled in; the config merges over tauri.conf.json.
      READAWARE_ACCEPTANCE_IDENTITY: E2E_IDENTIFIER,
      TAURI_CONFIG: readFileSync(E2E_CONFIG, "utf8"),
    },
  );
  return {};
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
  /** A data directory to start from: the app gets a copy of it, and `library` is added to that. */
  data?: string;
  viewport?: Viewport;
  /** Leave the profile (data, `app.log`) behind on close; see `KEEP_PROFILES_ENV`. */
  keepProfile?: boolean;
  /**
   * The system language the app starts under; English unless a test asks for
   * another. Not on Windows: there wry gives WebView2 the user's own display
   * language, which nothing a launch passes overrides.
   */
  locale?: string;
  /**
   * The sync relay this device talks to instead of `E2E_RELAY_ORIGIN`: a
   * `LocalRelay` on another port, or a device's lane of the fault proxy
   * (fault-proxy.ts). It goes into the developer relay override the app reads
   * from its settings store (`read-aware-sync-relay-url`, sync-scheduler.ts).
   */
  relay?: string;
  /**
   * The root of a closed instance's profile (`keepProfile`) to go on from: its
   * home moves into the new profile and the old root is removed, so the app
   * starts as that device, with its library, settings and webview storage.
   */
  resume?: string;
  /**
   * What this app may log as an error: the failures its tests cause on purpose,
   * matched against the log line. Anything else fails the test file as the app
   * closes (unexpected-errors.ts). "any" for an app nobody asserts about, or
   * one whose tests are made of failures.
   */
  errors?: RegExp[] | "any";
  /** Hears of the new profile as soon as it holds the resumed device, before the app starts. */
  onProfile?: (profile: Profile) => void;
}

/** The app's settings key for the developer relay override (sync-scheduler.ts). */
const RELAY_URL_KEY = "read-aware-sync-relay-url";

/**
 * Set to `1` to keep every instance's profile, its `app.log` included, after
 * the instance closes. CI sets it and uploads the profiles when a run fails.
 */
export const KEEP_PROFILES_ENV = "READAWARE_E2E_KEEP_PROFILES";

/** Starts an isolated ReadAware with a throwaway library. */
export async function launchReadAware(options: ReadAwareLaunchOptions = {}): Promise<LaunchedApp> {
  await prepareOnce();
  const locale = options.locale ?? "en-US";
  let checked: ReadyCheck = frontendMounted;
  return launch({
    binary: appBinary(),
    identifier: E2E_IDENTIFIER,
    env: { ...(await virtualDisplay()), ...linuxLocale(locale) },
    viewport: options.viewport,
    keepProfile: options.keepProfile ?? process.env[KEEP_PROFILES_ENV] === "1",
    locale,
    seed: async (profile) => {
      if (options.resume) resumeProfile(options.resume, profile);
      if (options.data) cloneDirectory(options.data, profile.dataDir);
      if (options.errors !== "any") checked = failOnUnexpectedErrors(frontendMounted, profile, options.errors);
      options.onProfile?.(profile);
      if (!options.library?.length && !options.relay) return;
      if (!existsSync(join(profile.dataDir, "read-aware.db"))) {
        await run([raBinary(), "--data-dir", profile.dataDir, "init"], REPO_ROOT);
      }
      if (options.library?.length) {
        await run(
          [raBinary(), "--data-dir", profile.dataDir, "import", ...options.library.map((file) => resolve(file))],
          REPO_ROOT,
        );
      }
      if (options.relay) setRelayOverride(profile.dataDir, options.relay);
    },
    // Asked of every start, a restart's too.
    ready: async (app, timeout) => {
      await checked(app, timeout);
      await standInForClipboard(app);
      collectCoverage(app);
    },
  });
}

/**
 * WebKitGTK reads its languages from the process's locale (`setlocale`), not
 * from `LANGUAGE`, the one variable Understudy's `locale` sets. The system
 * must have the locale generated: with one it lacks, the webview says English.
 */
function linuxLocale(locale: string): Record<string, string> {
  return process.platform === "linux" ? { LC_ALL: `${locale.replace("-", "_")}.UTF-8` } : {};
}

/** Copies a directory, sharing its files' blocks where the file system can: a library of thousands of books at once. */
function cloneDirectory(from: string, to: string): void {
  cpSync(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE });
}

/** Moves the home and the log of a closed instance's profile into `profile`, in place of the old root. */
function resumeProfile(root: string, profile: Profile): void {
  rmSync(profile.home, { recursive: true, force: true });
  renameSync(join(root, "home"), profile.home);
  const log = join(root, "app.log");
  if (existsSync(log)) renameSync(log, profile.logFile);
  rmSync(root, { recursive: true, force: true });
}

/** Writes the developer relay override into a library's device-local settings (`app_kv`). */
export function setRelayOverride(dataDir: string, relay: string): void {
  const db = new Database(join(dataDir, "read-aware.db"));
  try {
    db.run(
      "INSERT INTO app_kv (key, value_json, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
      [RELAY_URL_KEY, JSON.stringify(relay), new Date().toISOString()],
    );
  } finally {
    db.close();
  }
}

/** The frontend has mounted and dismissed its boot splash. */
export const frontendMounted: ReadyCheck = async (app, timeout) => {
  await app.waitForFunction(
    () => (document.getElementById("root")?.childElementCount ?? 0) > 0 && !document.getElementById("ra-splash"),
    undefined,
    { timeout, interval: 25 },
  );
};

/** Runs `command` to its end and returns what it printed; a failure throws with all of its output. */
export async function run(
  command: string[],
  cwd: string,
  env: Record<string, string> = {},
  /** Ends the command, with everything it started, once it has run this long. */
  timeout?: number,
): Promise<string> {
  const child = Bun.spawn(command, { cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  const timer = timeout === undefined ? undefined : setTimeout(() => void stopTree(child), timeout);
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  clearTimeout(timer);
  if (code !== 0) throw new Error(`${command.join(" ")} failed (${code}):\n${(stdout + stderr).slice(-8_000)}`);
  return stdout;
}
