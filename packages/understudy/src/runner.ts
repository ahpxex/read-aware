/**
 * `understudy test`: prepares the app once through the config, then runs the
 * test files with `bun test`, several files at a time in worker processes.
 * Every file launches its own isolated instances.
 *
 *   understudy test                  every test file
 *   understudy test reader           files whose name contains "reader"
 *   understudy test --parallel=1     one file at a time
 *
 * Other options go to `bun test` unchanged.
 */
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type LoadedConfig, PREPARED_ENV } from "./config";

export async function runTests({ config, path }: LoadedConfig, args: string[]): Promise<number> {
  if (!config.test) throw new Error(`${path} defines no test directory`);
  const dir = resolve(dirname(path), config.test.dir);
  const suffix = config.test.suffix ?? ".e2e.ts";
  const filters = args.filter((arg) => !arg.startsWith("-"));
  const options = args.filter((arg) => arg.startsWith("-"));
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(suffix))
    .filter((name) => filters.length === 0 || filters.some((filter) => name.includes(filter)))
    .map((name) => join(dir, name));
  if (files.length === 0) throw new Error(`No *${suffix} files in ${dir} match ${filters.join(", ") || "anything"}`);

  const started = performance.now();
  const prepared = await config.prepare?.((line) => console.log(line));
  try {
    console.log(`Prepared in ${((performance.now() - started) / 1000).toFixed(1)} s`);
    const parallel = options.some((option) => option.startsWith("--parallel"))
      ? []
      : [`--parallel=${Math.min(files.length, config.test.parallel ?? 4)}`];
    const timeout = options.some((option) => option.startsWith("--timeout"))
      ? []
      : [`--timeout=${config.test.timeout ?? 120_000}`];
    const test = Bun.spawn([process.execPath, "test", ...timeout, ...parallel, ...options, ...files], {
      cwd: dir,
      env: { ...process.env, [PREPARED_ENV]: "1" },
      stdout: "inherit",
      stderr: "inherit",
    });
    return await test.exited;
  } finally {
    await prepared?.stop?.();
  }
}
