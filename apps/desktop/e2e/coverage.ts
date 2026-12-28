import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { App } from "@ahpx/understudy";

/** The directory a coverage run gathers in (scripts/e2e-coverage.ts); unset in every other run. */
export const COVERAGE_DIR_ENV = "READAWARE_E2E_COVERAGE_DIR";

/** What ran in a file: ids of its functions and statements, and `branch:way` of its branches. */
export type Hits = Record<string, { f: string[]; s: string[]; b: string[] }>;

const collected = new WeakSet<App>();

/**
 * In a coverage run, asks the page what has run in it since the last time:
 * after everything a test does or checks, and in between. A restart, a reload or
 * a crash takes the page's counts with it, so the end would be too late.
 */
export function collectCoverage(app: App): void {
  const dir = process.env[COVERAGE_DIR_ENV];
  if (!dir || collected.has(app)) return;
  collected.add(app);
  const hits: Record<string, Record<"f" | "s" | "b", Set<string>>> = {};
  const file = join(dir, "hits", `${crypto.randomUUID()}.json`);
  mkdirSync(join(dir, "hits"), { recursive: true });

  const ask = async () => {
    for (const [path, ran] of Object.entries(await app.evaluate(newHits, undefined, { timeout: 5_000 }))) {
      hits[path] ??= { f: new Set(), s: new Set(), b: new Set() };
      for (const kind of ["f", "s", "b"] as const) for (const id of ran[kind]) hits[path][kind].add(id);
    }
  };
  const save = () =>
    writeFileSync(
      file,
      JSON.stringify(hits, (_, value: unknown) => (value instanceof Set ? [...value] : value)),
    );

  const run = app.run.bind(app);
  app.run = async <T>(...operation: Parameters<App["run"]>): Promise<T> => {
    const result = await run<T>(...operation);
    // A page on its way out does not answer.
    await ask().then(save, () => undefined);
    return result;
  };

  let closed = false;
  let misses = 0;
  const close = app.close.bind(app);
  app.close = async () => {
    closed = true;
    // An app that is already gone has told what it could.
    await ask().catch(() => undefined);
    save();
    await close();
  };
  const inBetween = async () => {
    while (!closed && misses < 10) {
      await Bun.sleep(500);
      if (closed) return;
      try {
        await ask();
        save();
        misses = 0;
      } catch {
        // Reloading, busy, or gone by a restart or a crash.
        misses += 1;
      }
    }
  };
  void inBetween().catch((error: unknown) => console.warn("Coverage is no longer gathered:", error));
}

/** Runs in the page: what ran since it was last asked. */
function newHits(): Hits {
  type Counts = Record<string, { f: Record<string, number>; s: Record<string, number>; b: Record<string, number[]> }>;
  const page = window as unknown as { __coverage__?: Counts; __coverageTold__?: Set<string> };
  page.__coverageTold__ ??= new Set();
  const told = page.__coverageTold__;
  const result: Hits = {};
  for (const [path, counts] of Object.entries(page.__coverage__ ?? {})) {
    const ran: Hits[string] = { f: [], s: [], b: [] };
    const note = (kind: "f" | "s" | "b", id: string, count: number) => {
      const key = `${path}|${kind}${id}`;
      if (count === 0 || told.has(key)) return;
      told.add(key);
      ran[kind].push(id);
    };
    for (const id in counts.f) note("f", id, counts.f[id] ?? 0);
    for (const id in counts.s) note("s", id, counts.s[id] ?? 0);
    for (const id in counts.b) counts.b[id]?.forEach((count, way) => note("b", `${id}:${way}`, count));
    if (ran.f.length + ran.s.length + ran.b.length > 0) result[path] = ran;
  }
  return result;
}
