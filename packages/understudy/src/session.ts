/**
 * Sessions the plugin publishes (crates/tauri-plugin-understudy): where the
 * endpoint listens and its token.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export interface SessionInfo {
  version: number;
  pid: number;
  port: number;
  token: string;
  identifier: string;
  isolated: boolean;
  /** The profile root of an isolated instance. */
  root?: string;
}

/**
 * Where an app started without an explicit session path publishes it: its
 * cache directory, as Tauri's `app_cache_dir` resolves it (`dirs::cache_dir`
 * joined with the identifier), which only the user can write to.
 */
export function defaultSessionPath(identifier: string): string {
  return join(userCacheDir(), identifier, "understudy-session.json");
}

function userCacheDir(): string {
  const env = process.env;
  switch (process.platform) {
    case "darwin":
      return join(homedir(), "Library", "Caches");
    case "win32":
      if (!env.LOCALAPPDATA) throw new Error("LOCALAPPDATA is not set");
      return env.LOCALAPPDATA;
    default:
      // XDG ignores a relative XDG_CACHE_HOME, as `dirs` does.
      return env.XDG_CACHE_HOME && isAbsolute(env.XDG_CACHE_HOME) ? env.XDG_CACHE_HOME : join(homedir(), ".cache");
  }
}

export function readSession(path: string): SessionInfo {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(
        `No Understudy session at ${path}. Start a debug build of the app with the plugin, ` +
          "or launch an isolated instance.",
      );
    }
    throw error;
  }
  return parseSession(text, path);
}

/** Reads a published session's text; `source` names where it came from in errors. */
export function parseSession(text: string, source: string): SessionInfo {
  const session = JSON.parse(text) as SessionInfo;
  if (session.version !== 1 || typeof session.port !== "number" || typeof session.token !== "string") {
    throw new Error(`Unsupported Understudy session in ${source}`);
  }
  return session;
}

/** Whether the process that published the session still runs. */
export function isAlive(session: SessionInfo): boolean {
  try {
    process.kill(session.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
