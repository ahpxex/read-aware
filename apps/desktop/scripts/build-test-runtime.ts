/**
 * Builds the ReadAware test runtime: the desktop app as plugin authors drive
 * it in their end-to-end tests, without this repository.
 *
 *   bun run --cwd apps/desktop build:test-runtime
 *
 * It is the shipping app with Understudy compiled in (`understudy` feature),
 * so it needs debug assertions (Understudy refuses to compile without them);
 * the `test-runtime` cargo profile keeps them on an optimized build. Unlike the
 * repository's own e2e build it serves no dev frontend: the frontend and the
 * built-in plugins are embedded (`tauri/custom-protocol`), as in a release.
 * It runs under the e2e identity (tauri.e2e.conf.json), the only identity that
 * accepts isolated launches, and its sync relay points at the local origin the
 * e2e relay listens on, so a test never reaches the production relay.
 *
 * Output, under target/test-runtime/:
 *   ReadAware-test-runtime-<version>-<platform>/   read-aware-desktop, ra, runtime.json
 *   ReadAware-test-runtime-<version>-<platform>.tar.gz
 * The release workflow uploads the archive with every version; the plugin
 * marketplace's harness downloads the one matching its contract.
 */
import { mkdirSync, readFileSync, rmSync, copyFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { E2E_RELAY_ORIGIN, run } from "../e2e/readaware";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const DESKTOP = join(REPO_ROOT, "apps/desktop");
const E2E_CONFIG = join(DESKTOP, "src-tauri/tauri.e2e.conf.json");
const PROFILE = "test-runtime";
const EXE = process.platform === "win32" ? ".exe" : "";

/** The platform names the release assets use. */
export function runtimePlatform(platform = process.platform, arch = process.arch): string {
  const os = { darwin: "macos", linux: "linux", win32: "windows" }[platform as "darwin" | "linux" | "win32"];
  const cpu = { arm64: "arm64", x64: "x64" }[arch as "arm64" | "x64"];
  if (!os || !cpu) throw new Error(`No test runtime for ${platform}-${arch}`);
  return `${os}-${cpu}`;
}

/** What runtime.json records; the marketplace harness reads it. */
export interface TestRuntimeManifest {
  format: 1;
  appVersion: string;
  platform: string;
  identifier: string;
  app: string;
  ra: string;
  relayOrigin: string;
}

async function main(): Promise<void> {
  const log = (line: string) => console.log(line);
  const appVersion = (
    JSON.parse(readFileSync(join(DESKTOP, "src-tauri/tauri.conf.json"), "utf8")) as { version: string }
  ).version;
  const e2eConfig = readFileSync(E2E_CONFIG, "utf8");
  const identifier = (JSON.parse(e2eConfig) as { identifier: string }).identifier;
  const platform = runtimePlatform();
  const name = `ReadAware-test-runtime-${appVersion}-${platform}`;

  log("Building the bundled plugins, the reader engine and the frontend…");
  // The relay URL takes precedence over any .env file Vite would read.
  await run([process.execPath, "run", "build:frontend"], DESKTOP, { VITE_READAWARE_RELAY_URL: E2E_RELAY_ORIGIN });

  log(`Building the app (cargo profile ${PROFILE}, Understudy, embedded frontend)…`);
  const identity = { READAWARE_ACCEPTANCE_IDENTITY: identifier, TAURI_CONFIG: e2eConfig };
  await run(
    [
      "cargo",
      "build",
      "--locked",
      "--profile",
      PROFILE,
      "-p",
      "read-aware-desktop",
      "--features",
      "understudy,tauri/custom-protocol",
    ],
    REPO_ROOT,
    identity,
  );
  log("Building `ra`…");
  await run(["cargo", "build", "--locked", "--profile", PROFILE, "-p", "read-aware-cli"], REPO_ROOT);

  const outDir = join(REPO_ROOT, "target/test-runtime");
  const staged = join(outDir, name);
  // A fresh directory per build: nothing from an older runtime may ride along.
  if (existsSync(staged)) rmSync(staged, { recursive: true });
  mkdirSync(staged, { recursive: true });
  const manifest: TestRuntimeManifest = {
    format: 1,
    appVersion,
    platform,
    identifier,
    app: `read-aware-desktop${EXE}`,
    ra: `ra${EXE}`,
    relayOrigin: E2E_RELAY_ORIGIN,
  };
  for (const file of [manifest.app, manifest.ra])
    copyFileSync(join(REPO_ROOT, "target", PROFILE, file), join(staged, file));
  writeFileSync(join(staged, "runtime.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  const archive = join(outDir, `${name}.tar.gz`);
  await run(["tar", "-czf", archive, "-C", outDir, name], REPO_ROOT);
  log(`Test runtime: ${staged}`);
  log(`Archive: ${archive}`);
}

if (import.meta.main) await main();
