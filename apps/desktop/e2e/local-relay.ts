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
import { E2E_RELAY_ORIGIN, packageBin, REPO_ROOT, run, stopTree } from "./readaware";

const RELAY = join(REPO_ROOT, "apps/relay");
const WRANGLER = packageBin(RELAY, "wrangler");
/** The D1 database's name in apps/relay/wrangler.jsonc. */
const DATABASE = "read-aware-relay";
/** Workerd's devtools port; wrangler's default (9229) is taken by any other `wrangler dev`. */
const INSPECTOR_PORT = 9396;

/** Keeps wrangler non-interactive and without telemetry. */
const WRANGLER_ENV = { WRANGLER_SEND_METRICS: "false", CI: "1" };

export class LocalRelay {
  private child: ReturnType<typeof Bun.spawn> | null = null;
  private constructor(
    private readonly root: string,
    /** Where the relay listens. */
    readonly origin: string,
    private readonly inspectorPort: number,
    /** The directory outlives the relay: `stop` leaves it, and a later start finds what it stored. */
    private readonly keepsState: boolean,
  ) {}

  /**
   * Applies the relay's pending migrations and starts the Worker, on
   * `E2E_RELAY_ORIGIN` unless `origin` says otherwise. Its state goes into a
   * throwaway directory, or into `root`, which is kept (a sandbox's relay,
   * ../sandbox, remembers its accounts from one run to the next).
   */
  static async start(options: { origin?: string; root?: string } = {}): Promise<LocalRelay> {
    const origin = options.origin ?? E2E_RELAY_ORIGIN;
    if (await answers(origin)) {
      throw new Error(`Something already answers on ${origin}; the e2e relay needs that address.`);
    }
    const root = options.root ?? mkdtempSync(join(tmpdir(), "readaware-e2e-relay-"));
    const state = join(root, "state");
    mkdirSync(state, { recursive: true });
    // An empty env file in place of .dev.vars: no secret of the developer's.
    const envFile = join(root, "empty.env");
    writeFileSync(envFile, "");
    const migrate = () =>
      run(
        [WRANGLER, "d1", "migrations", "apply", DATABASE, "--local", `--persist-to=${state}`, `--env-file=${envFile}`],
        RELAY,
        WRANGLER_ENV,
        30_000,
      );
    // On Windows wrangler has been seen to apply every migration and then never
    // exit. Applying again is safe: it takes only what is still pending.
    await migrate().catch((error) => {
      console.warn("applying the relay's migrations again:", error);
      return migrate();
    });
    const relay = new LocalRelay(
      root,
      origin,
      origin === E2E_RELAY_ORIGIN ? INSPECTOR_PORT : await freePort(),
      options.root !== undefined,
    );
    await relay.serve();
    return relay;
  }

  /**
   * Takes the relay away while keeping everything it stored, as an outage or
   * a lost connection looks to the apps: requests to it fail until `resume`.
   * A relay that stops answering without going away is the fault proxy's
   * `hold` (fault-proxy.ts).
   */
  async halt(): Promise<void> {
    const child = this.child;
    this.child = null;
    if (!child) return;
    await stopTree(child);
    const deadline = Date.now() + 10_000;
    while (await answers(this.origin)) {
      if (Date.now() > deadline) throw new Error(`The e2e relay still answers on ${this.origin} after halting.`);
      await Bun.sleep(100);
    }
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
   * Not SQLite's `-shm`: it indexes the log beside it by page number and
   * holds no content, and SQLite locks bytes of it while it works, which
   * makes Windows refuse to read them (EBUSY).
   */
  storedFiles(): Map<string, Uint8Array> {
    const files = new Map<string, Uint8Array>();
    const state = join(this.root, "state");
    for (const entry of readdirSync(state, { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && !entry.name.endsWith("-shm")) {
        const path = join(entry.parentPath, entry.name);
        files.set(path.slice(state.length), readFileSync(path));
      }
    }
    return files;
  }

  /** The bytes the relay charges `email`'s account for stored files. */
  async blobBytesUsed(email: string): Promise<number> {
    const row = await this.account(email);
    if (!row) throw new Error(`the relay has no account for ${email}`);
    return row.used;
  }

  /** `email`'s line in the relay's ledger in D1, read through wrangler as the operator would; none without an account. */
  async account(email: string): Promise<{ used: number } | undefined> {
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
    return result?.results[0];
  }

  /** Stops the Worker and removes its state, unless it was started on a directory of the caller's. */
  async stop(): Promise<void> {
    await this.halt();
    if (!this.keepsState) await removeReleased(this.root);
  }
}

/**
 * Removes a directory a process that just ended kept files open in. Windows
 * lets go of them a moment after the exit, and refuses the removal until then.
 */
export async function removeReleased(path: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!["EBUSY", "EPERM", "ENOTEMPTY"].includes(code) || Date.now() > deadline) throw error;
      await Bun.sleep(100);
    }
  }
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
