/** Where sandboxes live on disk, and what each one remembers between runs. */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isRunning, type Viewport } from "@ahpx/understudy";
import { REPO_ROOT } from "../e2e/readaware";

/** Every sandbox is a directory here; git ignores it. */
export const SANDBOX_ROOT = resolve(process.env.READAWARE_SANDBOX_ROOT ?? join(REPO_ROOT, ".sandbox"));
/** Generated books, shared by all sandboxes. The dot keeps it from being a sandbox's name. */
export const LIBRARY_CACHE = join(SANDBOX_ROOT, ".books");

export interface DeviceRecord {
  /** The root of its profile, renewed at every start; null before the first. */
  profile: string | null;
  /** The port of its lane to the relay: fixed, because the app keeps the address. */
  lanePort: number;
  locale: string;
  viewport?: Viewport;
}

export interface SandboxManifest {
  version: 1;
  /** Whether it has a relay; without one its devices reach no sync server at all. */
  relay: boolean;
  /** Whether it runs the app as optimized as a release, rather than the e2e build. */
  optimized?: boolean;
  ports: { relay: number; model: number; webdav: number; webdavLane: number };
  /** Whether the relay's account has its passphrase: later devices connect to an existing one. */
  account: boolean;
  devices: Record<string, DeviceRecord>;
}

/** How the command line reaches a sandbox's host while it runs. */
export interface HostAddress {
  pid: number;
  port: number;
  token: string;
}

export function validName(name: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,31}$/i.test(name);
}

export const sandboxDir = (name: string) => join(SANDBOX_ROOT, name);
const manifestFile = (name: string) => join(sandboxDir(name), "sandbox.json");
export const hostFile = (name: string) => join(sandboxDir(name), "host.json");
export const hostLog = (name: string) => join(sandboxDir(name), "host.log");

export function readManifest(name: string): SandboxManifest | null {
  if (!existsSync(manifestFile(name))) return null;
  const manifest = JSON.parse(readFileSync(manifestFile(name), "utf8")) as SandboxManifest;
  if (manifest.version !== 1) throw new Error(`${manifestFile(name)} has version ${String(manifest.version)}, not 1`);
  return manifest;
}

export function writeManifest(name: string, manifest: SandboxManifest): void {
  mkdirSync(sandboxDir(name), { recursive: true });
  const partial = `${manifestFile(name)}.partial`;
  writeFileSync(partial, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(partial, manifestFile(name));
}

/** The host of a sandbox, if it runs. */
export function runningHost(name: string): HostAddress | null {
  if (!existsSync(hostFile(name))) return null;
  const host = JSON.parse(readFileSync(hostFile(name), "utf8")) as HostAddress;
  return isRunning(host.pid) ? host : null;
}

export function sandboxNames(): string[] {
  if (!existsSync(SANDBOX_ROOT)) return [];
  return readdirSync(SANDBOX_ROOT).filter((name) => validName(name) && existsSync(manifestFile(name)));
}
