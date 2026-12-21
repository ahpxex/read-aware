/**
 * The first-party sync relay (apps/relay) for end-to-end tests: the real
 * Worker under `wrangler dev --local`, as `bun run dev` runs it there, with
 * its D1 database, mailbox Durable Objects and R2 bucket kept in a throwaway
 * directory. Sign-in links come back in the response instead of by mail
 * (MAGIC_LINK_ECHO), which the app's connect dialog fills in, and the
 * developer's `.dev.vars` secrets (billing, admin) stay unloaded.
 *
 * By default it listens on `E2E_RELAY_ORIGIN`, the address baked into the e2e
 * frontend, so one test file at a time can use it that way. A relay started
 * on another address (`LocalRelay.start({ origin: await freeOrigin() })`)
 * serves devices launched with that address as their relay override
 * (`launchReadAware({ relay })`), usually through the fault proxy, and runs
 * beside any other.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { E2E_RELAY_ORIGIN, REPO_ROOT, run } from "./readaware";

const RELAY = join(REPO_ROOT, "apps/relay");
const WRANGLER = join(RELAY, "node_modules/.bin/wrangler");
/** The D1 database's name in apps/relay/wrangler.jsonc. */
const DATABASE = "read-aware-relay";
/** Workerd's devtools port; wrangler's default (9229) is taken by any other `wrangler dev`. */
const INSPECTOR_PORT = 9396;

/** Keeps wrangler non-interactive and without telemetry. */
const WRANGLER_ENV = { WRANGLER_SEND_METRICS: "false", CI: "1" };

export class LocalRelay {
  private child: ReturnType<typeof Bun.spawn> | null = null;
  /** Processes frozen by `stall`, resumed by `unstall`. */
  private stalled: number[] = [];
  private constructor(
    private readonly root: string,
    /** Where the relay listens. */
    readonly origin: string,
    private readonly inspectorPort: number,
  ) {}

  /**
   * Applies the relay's migrations to a fresh state directory and starts the
   * Worker on it, on `E2E_RELAY_ORIGIN` unless `origin` says otherwise.
   */
  static async start(options: { origin?: string } = {}): Promise<LocalRelay> {
    const origin = options.origin ?? E2E_RELAY_ORIGIN;
    if (await answers(origin)) {
      throw new Error(`Something already answers on ${origin}; the e2e relay needs that address.`);
    }
    const root = mkdtempSync(join(tmpdir(), "readaware-e2e-relay-"));
    const state = join(root, "state");
    mkdirSync(state);
    // An empty env file in place of .dev.vars: no secret of the developer's.
    const envFile = join(root, "empty.env");
    writeFileSync(envFile, "");
    await run(
      [WRANGLER, "d1", "migrations", "apply", DATABASE, "--local", `--persist-to=${state}`, `--env-file=${envFile}`],
      RELAY,
      WRANGLER_ENV,
    );
    const relay = new LocalRelay(root, origin, origin === E2E_RELAY_ORIGIN ? INSPECTOR_PORT : await freePort());
    await relay.serve();
    return relay;
  }

  /**
   * Takes the relay away while keeping everything it stored, as an outage or
   * a lost connection looks to the apps: requests to it fail until `resume`.
   */
  async halt(): Promise<void> {
    this.unstall();
    const child = this.child;
    this.child = null;
    if (!child) return;
    child.kill();
    await child.exited;
    const deadline = Date.now() + 10_000;
    while (await answers(this.origin)) {
      if (Date.now() > deadline) throw new Error(`The e2e relay still answers on ${this.origin} after halting.`);
      await Bun.sleep(100);
    }
  }

  /**
   * Freezes the relay without closing its address, as a server that stops
   * answering: connections still open, and every request waits until
   * `unstall`. Unlike `halt`, where requests fail at once, a sync started
   * meanwhile keeps running for as long as the test needs to watch it. Keep a
   * stall well under the app's 30-second request deadline.
   *
   * What is frozen is the process listening on the relay's address (the
   * Worker runtime wrangler starts), and only after checking it descends from
   * this relay's own wrangler.
   */
  async stall(): Promise<void> {
    if (this.stalled.length > 0) return;
    const root = this.child?.pid;
    if (root === undefined) throw new Error("The e2e relay is not running; there is nothing to stall.");
    const listeners = await listeningPids(Number(new URL(this.origin).port));
    const own = [];
    for (const pid of listeners) if (await descendsFrom(pid, root)) own.push(pid);
    if (own.length === 0) throw new Error(`No process of the e2e relay listens on ${this.origin}.`);
    for (const pid of own) process.kill(pid, "SIGSTOP");
    this.stalled = own;
  }

  /** Lets a stalled relay answer again; the requests that waited go through. */
  unstall(): void {
    for (const pid of this.stalled) process.kill(pid, "SIGCONT");
    this.stalled = [];
  }

  /** Brings a halted relay back with what it stored. */
  async resume(): Promise<void> {
    if (this.child) return;
    if (await answers(this.origin)) {
      throw new Error(`Something already answers on ${this.origin}; the e2e relay needs that address.`);
    }
    await this.serve();
  }

  /** Starts the Worker on this relay's state directory and waits until it answers. */
  private async serve(): Promise<void> {
    const state = join(this.root, "state");
    const envFile = join(this.root, "empty.env");
    const { hostname, port } = new URL(this.origin);
    const child = Bun.spawn(
      [
        WRANGLER,
        "dev",
        "--local",
        `--ip=${hostname}`,
        `--port=${port}`,
        `--inspector-port=${this.inspectorPort}`,
        "--show-interactive-dev-session=false",
        `--persist-to=${state}`,
        `--env-file=${envFile}`,
        "--var=MAGIC_LINK_ECHO:1",
        "--var=APP_LINK_SCHEME:readaware-e2e",
        `--var=RELAY_ORIGIN:${this.origin}`,
      ],
      {
        cwd: RELAY,
        env: { ...process.env, ...WRANGLER_ENV },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]).then(
      ([out, err]) => out + err,
    );
    this.child = child;
    process.once("exit", () => child.kill());
    const deadline = Date.now() + 60_000;
    while (!(await answers(this.origin))) {
      if (child.exitCode !== null || Date.now() > deadline) {
        await this.stop();
        throw new Error(`The e2e relay did not start on ${this.origin}:\n${(await output).slice(-6_000)}`);
      }
      await Bun.sleep(100);
    }
  }

  /**
   * Every file the relay stored (database, mailboxes, uploaded files), by
   * path under its state directory, for checking what it holds in the clear.
   */
  storedFiles(): Map<string, Uint8Array> {
    const files = new Map<string, Uint8Array>();
    const state = join(this.root, "state");
    for (const entry of readdirSync(state, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) {
        const path = join(entry.parentPath, entry.name);
        files.set(path.slice(state.length), readFileSync(path));
      }
    }
    return files;
  }

  /**
   * The bytes the relay charges `email`'s account for stored files — its
   * ledger in D1, read through wrangler as the operator would.
   */
  async blobBytesUsed(email: string): Promise<number> {
    const child = Bun.spawn(
      [
        WRANGLER,
        "d1",
        "execute",
        DATABASE,
        "--local",
        `--persist-to=${join(this.root, "state")}`,
        `--env-file=${join(this.root, "empty.env")}`,
        "--json",
        `--command=SELECT blob_bytes_used AS used FROM accounts WHERE email = '${email.replaceAll("'", "''")}'`,
      ],
      { cwd: RELAY, env: { ...process.env, ...WRANGLER_ENV }, stdout: "pipe", stderr: "pipe" },
    );
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) throw new Error(`reading the relay's ledger failed (${code}):\n${(stdout + stderr).slice(-4_000)}`);
    const [result] = JSON.parse(stdout) as Array<{ results: Array<{ used: number }> }>;
    const row = result?.results[0];
    if (!row) throw new Error(`the relay has no account for ${email}`);
    return row.used;
  }

  /** Stops the Worker and removes its state. */
  async stop(): Promise<void> {
    await this.halt();
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** The processes listening on a local TCP port, as `lsof` reports them. */
async function listeningPids(port: number): Promise<number[]> {
  const child = Bun.spawn(["lsof", "-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { stdout: "pipe", stderr: "pipe" });
  const [stdout] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return [...new Set(stdout.split(/\s+/).filter(Boolean).map(Number))];
}

/** Whether `pid` is `root` or one of its descendants. */
async function descendsFrom(pid: number, root: number): Promise<boolean> {
  for (let current = pid; current > 1; ) {
    if (current === root) return true;
    const child = Bun.spawn(["ps", "-o", "ppid=", "-p", String(current)], { stdout: "pipe", stderr: "pipe" });
    const [stdout] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    const parent = Number(stdout.trim());
    if (!Number.isInteger(parent) || parent === current) return false;
    current = parent;
  }
  return false;
}

/** A local TCP port nothing listens on right now. */
export async function freePort(): Promise<number> {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
}

/** A loopback origin on a free port, for a relay that runs beside the one on `E2E_RELAY_ORIGIN`. */
export async function freeOrigin(): Promise<string> {
  return `http://127.0.0.1:${await freePort()}`;
}

/** The relay answers (any HTTP status) on its address. */
async function answers(origin: string): Promise<boolean> {
  try {
    await fetch(`${origin}/v1/account`, { signal: AbortSignal.timeout(1_000) });
    return true;
  } catch {
    return false;
  }
}
