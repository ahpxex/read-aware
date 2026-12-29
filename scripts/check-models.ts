/**
 * Checks the models in `specs` (docs/development/testing.md) with Quint and
 * TLC: every state a model can reach, not a sample of them. Each directory
 * holds the models of one area: `sync`, `conversation`, `stats`.
 *
 * Each file ends in instances of its model, and their names say what is
 * expected of the invariant `safe`:
 *
 * - `holds…`: the rules as the code has them. `safe` is true in every state.
 *   `holdsDeep…` takes minutes and runs only with `--deep`.
 * - `with…` / `without…`: one rule changed or taken away. `safe` must be
 *   violated, which shows that the rule is needed and that the model can see
 *   the failure it is there for.
 *
 *   bun scripts/check-models.ts [--deep] [--trace] [<file or file:instance>…]
 *
 * `--trace` prints the steps to every violation, the expected ones included.
 * Needs Java 21 or later (JAVA_HOME, or `java` on the PATH). The first run
 * downloads the checker: Quint from `specs/bun.lock`, Apalache by Quint.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir, totalmem } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const SPECS = join(ROOT, "specs");
const QUINT = join(SPECS, "node_modules/.bin/quint");
const MIN_JAVA = 21;
/** Far above what any instance takes; a run that reaches it hangs. */
const TIMEOUT_MS = 30 * 60_000;
/** The heap Quint gives TLC. */
const CHECK_MEMORY = 8 * 1024 ** 3;

/** `file` is the model's path under `specs`. */
type Instance = { file: string; name: string; expected: "holds" | "violated" };
type Outcome = { ok: boolean; line: string; output: string };

/** Every model, area by area; the checker's own packages are no models. */
export function modelFiles(): string[] {
  return readdirSync(SPECS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "node_modules")
    .flatMap((area) => readdirSync(join(SPECS, area.name)).map((file) => `${area.name}/${file}`))
    .filter((file) => file.endsWith(".qnt"))
    .sort();
}

export function instancesOf(file: string, source: string): Instance[] {
  const names = [...source.matchAll(/^module (\w+)/gm)].map((match) => match[1]!);
  const instances = names.flatMap((name): Instance[] => {
    if (name.startsWith("holds")) return [{ file, name, expected: "holds" }];
    if (name.startsWith("with")) return [{ file, name, expected: "violated" }];
    return [];
  });
  for (const expected of ["holds", "violated"] as const) {
    if (!instances.some((instance) => instance.expected === expected)) {
      throw new Error(`${file} has no instance whose invariant is ${expected === "holds" ? "held" : "violated"}`);
    }
  }
  return instances;
}

/**
 * What the checker found. A typo, a missing Java or a full disk also ends in a
 * failure, and must never pass for the violation a `without…` instance expects.
 */
export function verdictOf(output: string): "holds" | "violated" | "error" {
  if (/^\[ok\] No violation found/m.test(output)) return "holds";
  if (/^\[violation\] Found an issue/m.test(output) && /Invariant \S+ is violated/.test(output)) return "violated";
  return "error";
}

function requireJava(env: Record<string, string | undefined>): void {
  const java = Bun.which("java", { PATH: env.PATH });
  const report = java ? Bun.spawnSync([java, "-version"], { env }).stderr.toString() : "";
  const major = Number(/version "(\d+)/.exec(report)?.[1] ?? 0);
  if (major < MIN_JAVA) {
    throw new Error(`The model checker needs Java ${MIN_JAVA} or later; ${major ? `found ${major}` : "found none"}.`);
  }
}

function installQuint(): void {
  const install = Bun.spawnSync([process.execPath, "install", "--frozen-lockfile"], {
    cwd: SPECS,
    stdout: "ignore",
    stderr: "pipe",
  });
  if (install.exitCode !== 0 || !existsSync(QUINT)) {
    throw new Error(`Could not install Quint:\n${install.stderr.toString()}`);
  }
}

function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = listener;
  listener.stop(true);
  return port;
}

/** Two checks share neither the translator's port nor the directories it writes to. */
async function check(instance: Instance, scratch: string, env: Record<string, string | undefined>): Promise<Outcome> {
  const dir = join(scratch, `${basename(instance.file, ".qnt")}-${instance.name}`);
  mkdirSync(join(dir, "tmp"), { recursive: true });
  const started = performance.now();
  const child = Bun.spawn(
    [
      QUINT,
      "verify",
      "--backend=tlc",
      `--main=${instance.name}`,
      "--invariant=safe",
      `--server-endpoint=localhost:${freePort()}`,
      "--verbosity=3",
      join(SPECS, instance.file),
    ],
    {
      cwd: dir,
      env: { ...env, TMPDIR: join(dir, "tmp") },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      // Its own process group, so that the JVMs it starts end with it.
      detached: true,
    },
  );
  const stop = () => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // The whole group is gone already, which is what this is for.
    }
  };
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, TIMEOUT_MS);
  process.once("exit", stop);
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  await child.exited;
  clearTimeout(timer);
  stop();
  process.off("exit", stop);

  const output = stdout + stderr;
  const verdict = verdictOf(output);
  const ok = verdict === instance.expected;
  const states = /([\d,]+) distinct states found, 0 states left/.exec(output)?.[1];
  const found = timedOut
    ? "timed out"
    : verdict === "error"
      ? "the checker failed"
      : `safe ${verdict === "holds" ? "holds" : "is violated"}`;
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  return {
    ok,
    line: `${ok ? "✓" : "✗"} ${instance.file}:${instance.name}: ${found}${states ? `, ${states} states` : ""} (${seconds} s)`,
    output,
  };
}

async function main(args: string[]): Promise<number> {
  const deep = args.includes("--deep");
  const trace = args.includes("--trace");
  const wanted = args.filter((arg) => !arg.startsWith("--")).map((arg) => basename(arg).split(":"));
  const unknown = args.filter((arg) => arg.startsWith("--") && arg !== "--deep" && arg !== "--trace");
  if (unknown.length > 0) throw new Error(`Unknown option: ${unknown.join(", ")}`);

  const instances = modelFiles()
    .flatMap((file) => instancesOf(file, readFileSync(join(SPECS, file), "utf8")))
    .filter(({ file, name }) =>
      wanted.length > 0
        ? wanted.some(([f, n]) => basename(f!, ".qnt") === basename(file, ".qnt") && (n === undefined || n === name))
        : true,
    )
    .filter(({ name }) => deep || !name.startsWith("holdsDeep") || wanted.some(([, n]) => n === name));
  if (instances.length === 0) throw new Error("No model matches.");

  const env = { ...process.env };
  if (env.JAVA_HOME) env.PATH = `${join(env.JAVA_HOME, "bin")}${delimiter}${env.PATH ?? ""}`;
  requireJava(env);
  installQuint();

  const scratch = mkdtempSync(join(tmpdir(), "readaware-models-"));
  const failures: Outcome[] = [];
  const report = (outcome: Outcome) => {
    console.log(outcome.line);
    if (!outcome.ok) failures.push(outcome);
    if (trace || !outcome.ok) console.log(outcome.output);
  };
  // Ctrl-C goes through `exit`, where each running check takes its JVMs along.
  const interrupted = () => process.exit(130);
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  try {
    // The instances that hold visit every state and take longest: they go
    // first. One of them runs alone, so that parallel checks never race to
    // download the translator.
    const queue = instances.toSorted((a, b) => a.expected.localeCompare(b.expected));
    const first = queue.pop()!;
    report(await check(first, scratch, env));
    // Each check is a translator and a checker, one JVM each.
    const lanes = Math.max(1, Math.min(availableParallelism() / 2, Math.floor(totalmem() / CHECK_MEMORY)));
    await Promise.all(
      Array.from({ length: Math.ceil(lanes) }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) report(await check(next, scratch, env));
      }),
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (failures.length > 0) {
    console.error(`${failures.length} of ${instances.length} model checks failed.`);
    return 1;
  }
  console.log(`${instances.length} model checks passed.`);
  return 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
