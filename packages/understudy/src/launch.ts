/**
 * Isolated instances: an app binary built with the plugin, started with a
 * throwaway profile as its home, behind other windows and without taking
 * focus. Building the binary and serving its frontend belong to the app's
 * config (`prepare`); this module only owns profiles and processes.
 */
import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { App, type ReadyCheck } from "./app";
import { Endpoint } from "./endpoint";
import { readSession, type SessionInfo } from "./session";

export interface Viewport {
  width: number;
  height: number;
}

/** A throwaway profile and the directories the app resolves inside it. */
export interface Profile {
  readonly root: string;
  /** The app's HOME. */
  readonly home: string;
  /** Tauri's `app_data_dir` for the identifier. */
  readonly dataDir: string;
  /** Tauri's `app_cache_dir` for the identifier. */
  readonly cacheDir: string;
  /** Environment that points the app at this profile. */
  readonly env: Readonly<Record<string, string>>;
  /** The session file the instance publishes. */
  readonly sessionFile: string;
  /** The app's stdout and stderr. */
  readonly logFile: string;
}

export interface LaunchOptions {
  /** The app executable, a debug build with the plugin; relative to the current directory. */
  binary: string;
  /** The identity the binary runs under; the one its `validate` call reserves for isolated runs. */
  identifier: string;
  args?: string[];
  /** Extra environment for the app process. */
  env?: Record<string, string>;
  /** CSS pixels; 1280 x 800 by default. */
  viewport?: Viewport;
  /** Fills the profile before the app starts, e.g. with fixture data. */
  seed?: (profile: Profile) => Promise<void>;
  /** The app's own notion of ready, checked after the document has loaded. */
  ready?: ReadyCheck;
  /** Keep the profile directory after `close` (see `app.profile.root`). */
  keepProfile?: boolean;
  /** Startup deadline in milliseconds. */
  timeout?: number;
  /**
   * The language the system reports to the app, a BCP 47 tag such as `en-US`,
   * so the UI does not follow the host's. On macOS it goes in the arguments
   * (`-AppleLanguages`, `-AppleLocale`), which apps that reject unknown
   * arguments must tolerate; on Linux in `LANGUAGE`.
   */
  locale?: string;
}

export interface LaunchedApp extends App {
  readonly profile: Profile;
  /**
   * Quits the app as a user would and starts it again on the same profile,
   * as reopening it does. Resolves to the new instance once it is ready;
   * this one is closed, and the new one's `close` handles the profile.
   */
  restart(): Promise<LaunchedApp>;
}

/** Marks a profile directory that `launch` created; it holds the app identifier. */
const PROFILE_MARKER = ".understudy-profile";
const PROFILE_PREFIX = "understudy-";

/** Creates an empty profile for `identifier` and the environment that selects it. */
export function createProfile(identifier: string): Profile {
  const root = realpathSync(mkdtempSync(join(tmpdir(), PROFILE_PREFIX)));
  writeFileSync(join(root, PROFILE_MARKER), identifier);
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const env: Record<string, string> = { HOME: home };
  let dataDir: string;
  let cacheDir: string;
  if (process.platform === "darwin") {
    // Foundation, and with it WebKit's website data, reads this one.
    env.CFFIXED_USER_HOME = home;
    dataDir = join(home, "Library/Application Support", identifier);
    cacheDir = join(home, "Library/Caches", identifier);
  } else if (process.platform === "linux") {
    env.XDG_DATA_HOME = join(home, ".local/share");
    env.XDG_CONFIG_HOME = join(home, ".config");
    env.XDG_CACHE_HOME = join(home, ".cache");
    for (const dir of [env.XDG_DATA_HOME, env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME]) mkdirSync(dir, { recursive: true });
    dataDir = join(env.XDG_DATA_HOME, identifier);
    cacheDir = join(env.XDG_CACHE_HOME, identifier);
  } else {
    rmSync(root, { recursive: true, force: true });
    throw new Error("Isolated instances are supported on macOS and Linux");
  }
  return {
    root,
    home,
    dataDir,
    cacheDir,
    env,
    sessionFile: join(root, "session.json"),
    logFile: join(root, "app.log"),
  };
}

/** Instances this process started and has not closed: pid → profile to remove, unless kept. */
const running = new Map<number, { root: string; keepProfile: boolean }>();

/** Kills every instance this process started and removes their profiles. */
function stopAll(): void {
  for (const [pid, { root, keepProfile }] of running) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited.
    }
    if (!keepProfile) rmSync(root, { recursive: true, force: true });
  }
  running.clear();
}

// A test process that ends without closing its apps (a crash, an uncaught
// error) must not leave them running, or their profiles behind.
process.once("exit", stopAll);

// A signal ends the process without "exit", so while instances run, the
// signals that stop a test process (Ctrl-C, kill, a closed terminal) stop
// them first. Without another listener the signal is raised again, and its
// default action ends the process the way the sender meant.
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
let watchingSignals = false;

function onStopSignal(signal: NodeJS.Signals): void {
  stopAll();
  unwatchSignals();
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
}

function watchSignals(): void {
  if (watchingSignals) return;
  watchingSignals = true;
  for (const signal of STOP_SIGNALS) process.on(signal, onStopSignal);
}

function unwatchSignals(): void {
  if (!watchingSignals) return;
  watchingSignals = false;
  for (const signal of STOP_SIGNALS) process.off(signal, onStopSignal);
}

function track(pid: number, entry: { root: string; keepProfile: boolean }): void {
  running.set(pid, entry);
  watchSignals();
}

function untrack(pid: number): void {
  running.delete(pid);
  if (running.size === 0) unwatchSignals();
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function waitForExit(pid: number, timeout: number): Promise<boolean> {
  const deadline = Date.now() + timeout;
  while (isRunning(pid)) {
    if (Date.now() > deadline) return false;
    await Bun.sleep(20);
  }
  return true;
}

/** Profiles that `launch` created, in any process, for `identifier`, whose app still runs. */
export function liveProfiles(identifier: string): string[] {
  return readdirSync(tmpdir())
    .filter((name) => name.startsWith(PROFILE_PREFIX))
    .map((name) => join(tmpdir(), name))
    .filter((root) => {
      try {
        if (readFileSync(join(root, PROFILE_MARKER), "utf8") !== identifier) return false;
        return isRunning(readSession(join(root, "session.json")).pid);
      } catch {
        // Not a profile of ours, or removed while we looked: no live instance.
        return false;
      }
    });
}

export interface CloseOptions {
  /** The instance's session; read from `<root>/session.json` when omitted. */
  session?: SessionInfo;
  pid?: number;
  keepProfile?: boolean;
}

/**
 * Quits the isolated instance of a profile as a user would (through the app's
 * quit hook), kills it if it does not exit, and removes the profile if
 * `launch` created it. Resolves whether the profile was removed.
 */
export async function closeIsolated(root: string, options: CloseOptions = {}): Promise<boolean> {
  const sessionFile = join(root, "session.json");
  const session = options.session ?? (existsSync(sessionFile) ? readSession(sessionFile) : undefined);
  if (session) {
    if (!session.isolated || !session.root) {
      throw new Error(`The session of pid ${session.pid} belongs to a non-isolated app; refusing to remove a profile`);
    }
    if (realpathSync(session.root) !== realpathSync(root)) {
      throw new Error(`The session of pid ${session.pid} runs in ${session.root}, not ${root}`);
    }
  }
  const pid = options.pid ?? session?.pid;
  if (session) {
    try {
      await new Endpoint(session).quit();
    } catch {
      // Already gone: the wait below settles it.
    }
  }
  if (pid !== undefined && !(await waitForExit(pid, 15_000))) {
    process.kill(pid, "SIGKILL");
    await waitForExit(pid, 5_000);
  }
  if (pid !== undefined) untrack(pid);
  if (options.keepProfile || !existsSync(join(root, PROFILE_MARKER))) return false;
  await removeProfile(root);
  return true;
}

/** How long a removed profile must stay gone before it counts as removed. */
const PROFILE_SETTLE_MS = 500;

/**
 * Removes a profile whose app has exited. Helpers of the app can outlive it
 * by a moment (WebKit's networking process on macOS writes its cache into
 * the profile's HOME as it shuts down), so the profile is removed again
 * whenever it comes back within the settle window.
 */
async function removeProfile(root: string): Promise<void> {
  rmSync(root, { recursive: true, force: true });
  for (let quiet = 0; quiet < PROFILE_SETTLE_MS; quiet += 50) {
    await Bun.sleep(50);
    if (existsSync(root)) {
      rmSync(root, { recursive: true, force: true });
      quiet = 0;
    }
  }
}

/** Starts an isolated instance and resolves once it is ready. */
export async function launch(options: LaunchOptions): Promise<LaunchedApp> {
  const timeout = options.timeout ?? 60_000;
  const deadline = Date.now() + timeout;
  const profile = createProfile(options.identifier);
  try {
    await options.seed?.(profile);
  } catch (error) {
    if (!options.keepProfile) rmSync(profile.root, { recursive: true, force: true });
    throw error;
  }
  return start(profile, options, deadline);
}

/** Arguments and environment that make the system report `locale` to the app. */
function localeLaunch(locale: string | undefined): { args: string[]; env: Record<string, string> } {
  if (!locale) return { args: [], env: {} };
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale)) throw new Error(`Not a BCP 47 language tag: ${locale}`);
  const posix = locale.replace(/-/g, "_");
  if (process.platform === "darwin") {
    // The argument domain overrides the user's preferences for this process, WebKit's languages included.
    return { args: ["-AppleLanguages", `("${locale}")`, "-AppleLocale", posix], env: {} };
  }
  return { args: [], env: { LANGUAGE: posix } };
}

/** Starts the binary on a prepared profile and resolves once it is ready. */
async function start(profile: Profile, options: LaunchOptions, deadline: number): Promise<LaunchedApp> {
  const timeout = options.timeout ?? 60_000;
  // A previous instance that was killed leaves its session behind.
  rmSync(profile.sessionFile, { force: true });
  const viewport = options.viewport ?? { width: 1280, height: 800 };
  const log = openSync(profile.logFile, "a");
  // Resolved here: the child starts in the profile, where a relative path would point.
  const locale = localeLaunch(options.locale);
  const child = spawn(resolve(options.binary), [...(options.args ?? []), ...locale.args], {
    cwd: profile.root,
    env: {
      ...process.env,
      ...options.env,
      ...locale.env,
      ...profile.env,
      UNDERSTUDY_ROOT: profile.root,
      UNDERSTUDY_SESSION: profile.sessionFile,
      UNDERSTUDY_VIEWPORT: `${viewport.width}x${viewport.height}`,
    },
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  const pid = child.pid;
  if (pid === undefined) {
    rmSync(profile.root, { recursive: true, force: true });
    throw new Error(`Could not start ${options.binary}`);
  }
  track(pid, { root: profile.root, keepProfile: options.keepProfile ?? false });

  let session: SessionInfo | undefined;
  // Ends with `close` or `restart`; the profile's session file then belongs to no one or to the next instance.
  let current = true;
  let endpoint: Endpoint | undefined;
  const close = async () => {
    if (!current) return;
    current = false;
    endpoint?.retire(`The app (pid ${pid}) was closed`);
    await closeIsolated(profile.root, { pid, session, keepProfile: options.keepProfile });
  };
  const failStartup = async (reason: string): Promise<never> => {
    const output = existsSync(profile.logFile) ? readFileSync(profile.logFile, "utf8").slice(-6_000) : "";
    await close();
    throw new Error(`${reason}\n--- app log ---\n${output}`);
  };

  while (!existsSync(profile.sessionFile)) {
    if (!isRunning(pid)) return failStartup("The app exited during startup");
    if (Date.now() > deadline) return failStartup(`The app published no session within ${timeout} ms`);
    await Bun.sleep(10);
  }
  session = readSession(profile.sessionFile);
  endpoint = new Endpoint(session);
  const app = new App(endpoint, {
    close,
    ready: options.ready,
  }) as LaunchedApp;
  Object.defineProperty(app, "profile", { value: profile });
  Object.defineProperty(app, "restart", {
    value: async (): Promise<LaunchedApp> => {
      if (!current) throw new Error("This instance was already closed or restarted");
      current = false;
      endpoint?.retire(
        `The app (pid ${pid}) was restarted: drive the instance that restart() returned (app = await app.restart())`,
      );
      await closeIsolated(profile.root, { pid, session, keepProfile: true });
      return start(profile, options, Date.now() + timeout);
    },
  });
  try {
    await app.waitUntilReady(Math.max(1_000, deadline - Date.now()));
  } catch (error) {
    return failStartup(`The app did not become ready: ${String(error)}`);
  }
  return app;
}
