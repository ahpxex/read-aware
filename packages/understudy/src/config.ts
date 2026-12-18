/**
 * A project's `understudy.config.ts`: what the CLI and the test runner need to
 * know about the app. The file default-exports `defineConfig({...})`.
 */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { LaunchedApp, Viewport } from "./launch";

export const CONFIG_FILE = "understudy.config.ts";
/** Set once `prepare` has run, for the test workers and launches it covers. */
export const PREPARED_ENV = "UNDERSTUDY_PREPARED";

/** Something `prepare` started that outlives a single instance, such as a dev server. */
export interface Prepared {
  /** Stops it once no instance of the app needs it any more; awaited when it returns a promise. */
  stop?(): void | Promise<void>;
}

export interface UnderstudyConfig {
  /** Identity of the development build that commands drive when no session is named. */
  devIdentifier?: string;
  /**
   * Builds and serves what isolated instances need. The test runner calls it
   * once before the workers start and sets `PREPARED_ENV` for them; launches
   * from the CLI call it per instance.
   */
  prepare?(log: (line: string) => void): Promise<Prepared | undefined>;
  /** Starts one isolated instance; `args` are the arguments after `--` on `understudy launch`. */
  launch?(options: { viewport?: Viewport; args: string[] }): Promise<LaunchedApp>;
  test?: {
    /** Directory of the test files, relative to the config file. */
    dir: string;
    /** File name suffix; `.e2e.ts` by default. */
    suffix?: string;
    /** Most test files run at once; 4 by default. */
    parallel?: number;
    /** Per-test timeout in milliseconds; 120 000 by default. */
    timeout?: number;
  };
}

export function defineConfig(config: UnderstudyConfig): UnderstudyConfig {
  return config;
}

export interface LoadedConfig {
  config: UnderstudyConfig;
  /** The config file. */
  path: string;
}

/** Finds the config file from `start` upwards. */
export function findConfig(start = process.cwd()): string | undefined {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    const candidate = join(dir, CONFIG_FILE);
    if (existsSync(candidate)) return candidate;
    if (dirname(dir) === dir) return undefined;
  }
}

/** Loads the given config file, or the nearest one. */
export async function loadConfig(path?: string): Promise<LoadedConfig> {
  const file = path ? resolve(path) : findConfig();
  if (!file) throw new Error(`No ${CONFIG_FILE} here or in a parent directory; pass --config`);
  const module = (await import(file)) as { default?: UnderstudyConfig };
  if (!module.default) throw new Error(`${file} must default-export defineConfig({...})`);
  return { config: module.default, path: file };
}
