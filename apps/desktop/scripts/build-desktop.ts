/**
 * Builds the desktop bundles with `ra` inside: `tauri build`, given the same
 * arguments, after the CLI for the same target.
 *
 *   bun run build:desktop
 *   bun run --cwd apps/desktop build --target x86_64-apple-darwin
 *
 * The binary joins the bundle through a config of its own rather than
 * tauri.conf.json: Tauri's build script demands every declared binary, and
 * `cargo test`, `tauri dev` and the phone builds have no `ra` to give it.
 * Where it goes is what src-tauri/src/command_line_tool expects:
 *
 *   macOS, Linux   `readaware-cli` beside the app's own binary, signed with it
 *                  (`externalBin`); in a package that is /usr/bin, where `ra`
 *                  belongs to another package
 *   Windows        `cli/ra.exe`, a folder of its own to put on the PATH
 */
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const DESKTOP = join(REPO_ROOT, "apps/desktop");
const STAGED = join(REPO_ROOT, "target/bundled-cli");
/** The same directory as the config names it: from src-tauri. */
const STAGED_FROM_CONFIG = "../../../target/bundled-cli";

/** The staged file's name and the Tauri config that bundles it, for a Rust target. */
export function bundledCli(target: string): { file: string; config: object } {
  if (target.includes("windows")) {
    return { file: "ra.exe", config: { bundle: { resources: { [`${STAGED_FROM_CONFIG}/ra.exe`]: "cli/ra.exe" } } } };
  }
  return {
    // Tauri looks for the name with the target after it, and bundles it without.
    file: `readaware-cli-${target}`,
    config: { bundle: { externalBin: [`${STAGED_FROM_CONFIG}/readaware-cli`] } },
  };
}

/** The target `tauri build` is asked for, or undefined for this machine's. */
export function requestedTarget(args: string[]): string | undefined {
  const { values } = parseArgs({
    args,
    options: { target: { type: "string", short: "t" } },
    strict: false,
    allowPositionals: true,
  });
  return typeof values.target === "string" ? values.target : undefined;
}

async function run(command: string[], cwd: string): Promise<void> {
  const code = await Bun.spawn(command, { cwd, stdio: ["inherit", "inherit", "inherit"] }).exited;
  if (code !== 0) process.exit(code);
}

async function main(args: string[]): Promise<void> {
  const requested = requestedTarget(args);
  const target = requested ?? (await Bun.$`rustc --print host-tuple`.cwd(REPO_ROOT).text()).trim();
  await run(
    ["cargo", "build", "--locked", "--release", "-p", "read-aware-cli", ...(requested ? ["--target", requested] : [])],
    REPO_ROOT,
  );
  const { file, config } = bundledCli(target);
  mkdirSync(STAGED, { recursive: true });
  copyFileSync(
    join(REPO_ROOT, "target", requested ?? "", "release", target.includes("windows") ? "ra.exe" : "ra"),
    join(STAGED, file),
  );
  const configFile = join(STAGED, "tauri.conf.json");
  writeFileSync(configFile, JSON.stringify(config));
  await run([process.execPath, "run", "tauri", "build", "--config", configFile, ...args], DESKTOP);
}

if (import.meta.main) await main(process.argv.slice(2));
