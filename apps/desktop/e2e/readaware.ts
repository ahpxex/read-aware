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
import { Database } from "bun:sqlite";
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
export const APP_BINARY = join(REPO_ROOT, "target", PROFILE, `read-aware-desktop${EXE}`);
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

/** Builds the plugins, the reader engine and both binaries, and serves a warmed-up frontend. */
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
  const served = await serveFrontend(log);
  try {
    await warmFrontend(frontendOrigin(), log);
  } catch (error) {
    await served.stop?.();
    throw error;
  }
  return served;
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
  /**
   * The sync relay this device talks to instead of `E2E_RELAY_ORIGIN`: a
   * `LocalRelay` on another port, or a device's lane of the fault proxy
   * (fault-proxy.ts). It goes into the developer relay override the app reads
   * from its settings store (`read-aware-sync-relay-url`, sync-scheduler.ts).
   */
  relay?: string;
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
  return launch({
    binary: APP_BINARY,
    identifier: E2E_IDENTIFIER,
    viewport: options.viewport,
    keepProfile: options.keepProfile ?? process.env[KEEP_PROFILES_ENV] === "1",
    locale: options.locale ?? "en-US",
    seed: async (profile) => {
      if (!options.library?.length && !options.relay) return;
      await run([RA_BINARY, "--data-dir", profile.dataDir, "init"], REPO_ROOT);
      if (options.library?.length) {
        await run(
          [RA_BINARY, "--data-dir", profile.dataDir, "import", ...options.library.map((file) => resolve(file))],
          REPO_ROOT,
        );
      }
      if (options.relay) setRelayOverride(profile.dataDir, options.relay);
    },
    ready: frontendMounted,
  });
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

function frontendOrigin(): string {
  const config = JSON.parse(readFileSync(E2E_CONFIG, "utf8")) as { build: { devUrl: string } };
  return new URL(config.build.devUrl).origin;
}

/** The response header in which an e2e frontend names its checkout (apps/web/vite.config.ts). */
const CHECKOUT_HEADER = "x-readaware-checkout";

/** How long a run waits for another checkout's run to free the fixed frontend port. */
const FOREIGN_FRONTEND_PATIENCE_MS = 10 * 60_000;

/** Whose frontend answers on `origin`: this checkout's, another one's, or nobody's. */
async function frontendOn(origin: string): Promise<{ checkout: string | null; ours: boolean } | null> {
  try {
    const response = await fetch(origin, { signal: AbortSignal.timeout(2_000) });
    if (!response.ok || !(await response.text()).includes("ra-splash")) return null;
    const header = response.headers.get(CHECKOUT_HEADER);
    const checkout = header === null ? null : decodeURI(header);
    return { checkout, ours: checkout === REPO_ROOT };
  } catch {
    return null;
  }
}

/**
 * Waits until no other checkout serves its frontend on the port the e2e app
 * loads. The port is compiled into the app, so two checkouts cannot be tested
 * at once, and using the server that is there would test the other one's code
 * under this one's name.
 */
async function awaitForeignFrontend(origin: string, log: (line: string) => void): Promise<void> {
  const deadline = Date.now() + FOREIGN_FRONTEND_PATIENCE_MS;
  for (let announced = false; ; announced = true) {
    const served = await frontendOn(origin);
    if (!served || served.ours) return;
    const owner = served.checkout ?? "an unknown checkout";
    if (Date.now() > deadline) {
      throw new Error(`${origin} still serves the frontend of ${owner}; stop that run and try again.`);
    }
    if (!announced) log(`Waiting for the end-to-end run of ${owner} to free ${origin}…`);
    await Bun.sleep(1_000);
  }
}

/**
 * Serves apps/web on the e2e dev URL unless this checkout already does. The
 * result stops the server only if this process started it.
 */
async function serveFrontend(log: (line: string) => void): Promise<Prepared> {
  const origin = frontendOrigin();
  await awaitForeignFrontend(origin, log);
  if (await frontendOn(origin)) return {};
  log(`Serving the frontend on ${origin}…`);
  const child = Bun.spawn([packageBin(WEB, "vite"), "dev", "--port", new URL(origin).port, "--strictPort"], {
    cwd: WEB,
    // The relay takes precedence over apps/web/.env.development, which points
    // at the relay of `bun run dev`.
    env: { ...process.env, VITE_READAWARE_RELAY_URL: E2E_RELAY_ORIGIN, READAWARE_E2E_CHECKOUT: REPO_ROOT },
    stdout: "ignore",
    stderr: "pipe",
  });
  const stderr = new Response(child.stderr).text();
  process.once("exit", () => child.kill());
  const deadline = Date.now() + 60_000;
  while (!(await frontendOn(origin))?.ours) {
    if (child.exitCode !== null) {
      // Another run took the port first: wait for its turn to end, or use it
      // when it serves this checkout too.
      if (await frontendOn(origin)) return serveFrontend(log);
      throw new Error(`The frontend server exited (${child.exitCode}):\n${await stderr}`);
    }
    if (Date.now() > deadline) {
      await stopTree(child);
      throw new Error(`The frontend did not start on ${origin}:\n${await stderr}`);
    }
    await Bun.sleep(100);
  }
  return { stop: () => stopTree(child) };
}

/** Passes over the module graph before `warmFrontend` gives up on it settling. */
const WARM_UP_PASSES = 5;

/**
 * Has the dev server compile the app's whole module graph (the entry, every
 * static and dynamic import, lazily loaded sections included) before any
 * instance opens it, and repeats until a pass finds the same pre-bundled
 * dependencies as the one before.
 *
 * Vite compiles a module when it is first requested and pre-bundles a
 * dependency when it first sees it imported, reloading the open pages when
 * that changes the bundle. Left to the instances, a cold server (a fresh CI
 * runner) does that work while the first few apps start at once: on CI their
 * plugins' activation timed out and Settings took longer than a test waits.
 * Done here, no page is open yet, and every instance gets a ready frontend.
 */
async function warmFrontend(origin: string, log: (line: string) => void): Promise<void> {
  log("Warming up the frontend…");
  let previous: string | undefined;
  for (let pass = 0; pass < WARM_UP_PASSES; pass++) {
    const urls = await crawlModules(origin);
    const dependencies = [...urls]
      .filter((url) => url.startsWith("/node_modules/.vite/"))
      .sort()
      .join("\n");
    if (dependencies === previous) {
      log(`Warmed up ${urls.size} modules in ${pass + 1} passes.`);
      return;
    }
    previous = dependencies;
  }
  throw new Error(`The frontend's pre-bundled dependencies still changed after ${WARM_UP_PASSES} passes.`);
}

/**
 * What a page or module served by the dev server loads: imports and
 * re-exports, dynamic imports, module workers and other files it addresses
 * relative to itself (`new URL("…", import.meta.url)`), and page scripts.
 */
const REFERENCES = [
  /\b(?:import|export)\b[^"';]*?\bfrom\s*["']([^"']+)["']/g,
  /\bimport\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\bnew\s+URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g,
  /<script\b[^>]*\bsrc="([^"]+)"/g,
];

/** Requests the page and every module it reaches; returns the paths requested. */
async function crawlModules(origin: string): Promise<Set<string>> {
  const seen = new Set<string>(["/"]);
  const queue = ["/"];
  const visit = async (path: string) => {
    const url = new URL(path, origin);
    const response = await fetch(url);
    // A failed module fails the app the same way when it loads it; the
    // crawl only warms what loads.
    if (!response.ok) return;
    const type = response.headers.get("content-type") ?? "";
    if (!/javascript|html/.test(type)) return;
    const text = await response.text();
    for (const pattern of REFERENCES) {
      for (const [, specifier] of text.matchAll(pattern)) {
        if (!specifier) continue;
        // Bare specifiers never reach the browser; the dev server rewrites them.
        if (!/^(?:\.{0,2}\/)/.test(specifier) || specifier.startsWith("//")) continue;
        const target = new URL(specifier, url);
        const reached = target.pathname + target.search;
        if (target.origin !== url.origin || seen.has(reached)) continue;
        seen.add(reached);
        queue.push(reached);
      }
    }
  };
  // A few requests at a time, as a page loading its modules makes them. A
  // worker stops once nothing is queued and no request that could queue more
  // is still running.
  let running = 0;
  const workers = Array.from({ length: 8 }, async () => {
    for (;;) {
      const path = queue.shift();
      if (path === undefined) {
        if (running === 0) return;
        await Bun.sleep(10);
        continue;
      }
      running++;
      try {
        await visit(path);
      } finally {
        running--;
      }
    }
  });
  await Promise.all(workers);
  return seen;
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
