/**
 * The community marketplace client. The marketplace is a public GitHub repo
 * (Raycast model — plugins land via pull request); the app reads its
 * `registry.json` index and installs plugins by fetching their text files and
 * handing them to Rust to write (docs/plugins/plugin-system.md, "Lifecycle").
 *
 * Two mirrors: raw.githubusercontent.com is always fresh but unreachable on
 * some networks; jsDelivr is widely reachable but caches ~12h. The last mirror
 * that answered is remembered and tried first — on a network where raw is
 * blocked, every attempt there costs a full fetch timeout (and, behind TLS
 * interception, a burst of handshake-error noise in the logs), so we pay it
 * once, not on every registry check and every file of an install.
 */
import { AppError, ERR_PLUGIN_MARKETPLACE_INVALID, ERR_PLUGIN_MARKETPLACE_UNREACHABLE } from "@read-aware/core";
import {
  PLUGIN_PERMISSIONS,
  type InstalledPlugin,
  type PluginManifest,
  type PluginManifestTranslation,
  type PluginPermission,
} from "../lib/plugin-types";
import { localKV } from "@/platform/local-store";
import {
  isPluginWithdrawn,
  newestWithdrawnList,
  parseWithdrawnList,
  type WithdrawnList,
} from "../lib/withdrawn-plugins";
import { PluginManifestError, parseManifestJson } from "../lib/manifest";
import { installPluginFiles, type PluginInstallClaim } from "./plugin-host";
import type { PluginFilePayload } from "./plugin-backend";

export const MARKETPLACE_REPO = "ahpxex/readaware-plugins";
export const MARKETPLACE_REPO_URL = `https://github.com/${MARKETPLACE_REPO}`;

const SOURCES = [
  `https://raw.githubusercontent.com/${MARKETPLACE_REPO}/main`,
  `https://cdn.jsdelivr.net/gh/${MARKETPLACE_REPO}@main`,
];

const FETCH_TIMEOUT_MS = 8000;
const MIRROR_KEY = "read-aware-plugin-marketplace-mirror";

/** The configured mirrors with the last-known-good one moved to the front. */
export function orderMirrors(sources: readonly string[], preferred: string | null): string[] {
  if (!preferred || !sources.includes(preferred)) return [...sources];
  return [preferred, ...sources.filter((base) => base !== preferred)];
}

export type MarketplaceEntry = {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  minAppVersion?: string;
  permissions?: PluginPermission[];
  /** Extra files beyond manifest.json + the entry module, repo-relative to the plugin folder. */
  files?: string[];
  /** The listing's copy of `manifest.translations` (name and description only). */
  translations?: Record<string, Pick<PluginManifestTranslation, "name" | "description">>;
};

export type MarketplaceLoadState =
  | { status: "loading" }
  /** `error` is coded (`plugin/marketplace-*`), so its copy says whether retrying can help. */
  | { status: "error"; error: unknown }
  | { status: "ready"; entries: MarketplaceEntry[] };

/**
 * Fetches `path` from the first mirror that serves it, body and all, so a
 * mirror whose body breaks off falls through to the next one too. When none
 * does, the failure is `plugin/marketplace-unreachable`, with the last
 * mirror's error as its cause.
 */
async function fetchFromMirrors<T>(path: string, read: (response: Response) => Promise<T>): Promise<T> {
  let lastError: unknown = new Error("no marketplace source configured");
  for (const base of orderMirrors(SOURCES, localKV.getItem(MIRROR_KEY))) {
    try {
      const response = await fetch(`${base}/${path}`, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        cache: "no-store",
      });
      if (!response.ok) {
        lastError = new Error(`${response.status} for ${path}`);
        continue;
      }
      const body = await read(response);
      if (localKV.getItem(MIRROR_KEY) !== base) localKV.setItemAfterBackup(MIRROR_KEY, base);
      return body;
    } catch (error) {
      lastError = error;
    }
  }
  throw new AppError(ERR_PLUGIN_MARKETPLACE_UNREACHABLE, `no marketplace mirror served ${path}`, {
    cause: lastError,
  });
}

async function fetchText(path: string): Promise<string> {
  return fetchFromMirrors(path, (response) => response.text());
}

/** Extensions installed byte-for-byte (base64 through the IPC seam). */
const BINARY_EXTENSIONS = [".woff2", ".woff", ".ttf", ".otf", ".png", ".wasm"];

function isBinaryPath(path: string): boolean {
  const lower = path.toLowerCase();
  return BINARY_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

async function fetchFilePayload(base: string, name: string): Promise<PluginFilePayload> {
  if (!isBinaryPath(name)) {
    return { path: name, content: await fetchText(`${base}/${name}`) };
  }
  const bytes = new Uint8Array(await fetchFromMirrors(`${base}/${name}`, (response) => response.arrayBuffer()));
  // btoa needs a binary string; chunk to keep the argument sizes sane.
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return { path: name, content: btoa(binary), encoding: "base64" };
}

function asEntry(raw: unknown): MarketplaceEntry | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string" || typeof record.name !== "string" || typeof record.version !== "string") {
    return null;
  }
  const permissions = Array.isArray(record.permissions)
    ? record.permissions.filter((p): p is PluginPermission =>
        (PLUGIN_PERMISSIONS as readonly string[]).includes(p as string),
      )
    : undefined;
  return {
    id: record.id,
    name: record.name,
    version: record.version,
    description: typeof record.description === "string" ? record.description : undefined,
    author: typeof record.author === "string" ? record.author : undefined,
    minAppVersion: typeof record.minAppVersion === "string" ? record.minAppVersion : undefined,
    permissions,
    files: Array.isArray(record.files) ? record.files.filter((f): f is string => typeof f === "string") : undefined,
    translations: listingTranslations(record.translations),
  };
}

/**
 * Lenient like the rest of the listing: a malformed locale entry is dropped
 * rather than hiding the plugin, since the listing only labels it — install
 * validates the real manifest.
 */
function listingTranslations(raw: unknown): MarketplaceEntry["translations"] {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const translations: NonNullable<MarketplaceEntry["translations"]> = {};
  for (const [locale, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof entry !== "object" || entry === null) continue;
    const { name, description } = entry as Record<string, unknown>;
    const localized = {
      ...(typeof name === "string" && name.trim() ? { name: name.trim() } : {}),
      ...(typeof description === "string" && description.trim() ? { description: description.trim() } : {}),
    };
    if (Object.keys(localized).length > 0) translations[locale] = localized;
  }
  return Object.keys(translations).length > 0 ? translations : undefined;
}

export type MarketplaceRegistry = {
  /** What can be installed: a withdrawn release is not among them. */
  entries: MarketplaceEntry[];
  /** The newest list known, which a mirror's older registry does not undo. */
  withdrawn: WithdrawnList | null;
};

/** Fetch and shallowly validate the marketplace index. */
export async function fetchMarketplaceRegistry(): Promise<MarketplaceRegistry> {
  const text = await fetchText("registry.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new AppError(ERR_PLUGIN_MARKETPLACE_INVALID, "registry.json is not valid JSON", { cause: error });
  }
  const registry = parsed as { plugins?: unknown[]; withdrawn?: unknown } | null;
  const list = registry?.plugins;
  if (!Array.isArray(list)) throw new AppError(ERR_PLUGIN_MARKETPLACE_INVALID, "registry.json has no plugins array");
  const withdrawn = newestWithdrawnList(parseWithdrawnList(registry?.withdrawn));
  const entries = list
    .map(asEntry)
    .filter((entry): entry is MarketplaceEntry => entry !== null && !isPluginWithdrawn(entry, withdrawn));
  return { entries, withdrawn };
}

/**
 * Two-step marketplace install so the consent dialog sits between them:
 * fetch + validate the real manifest first (the registry index is a claim,
 * the manifest in the folder is the authority), then — only after the user
 * approves — download the remaining files and install.
 */
export async function prepareMarketplaceInstall(entry: MarketplaceEntry): Promise<{
  manifest: PluginManifest;
  /** The release's files, manifest first — exactly the manifest validated here. */
  download: () => Promise<PluginFilePayload[]>;
  /** Downloads and installs it; `claim` when the install already holds it (`withPluginInstall`). */
  complete: (
    grant?: import("@read-aware/plugin-types").PluginBookAccess,
    claim?: PluginInstallClaim,
  ) => Promise<InstalledPlugin>;
}> {
  const manifestText = await fetchText(`plugins/${entry.id}/manifest.json`);
  const manifest = parseManifestJson(manifestText);
  if (manifest.id !== entry.id) {
    throw new PluginManifestError(`marketplace manifest id "${manifest.id}" does not match listing "${entry.id}"`);
  }
  const download = async () => {
    const fileNames = [manifest.main ?? "main.js", ...(entry.files ?? [])];
    const files: PluginFilePayload[] = [{ path: "manifest.json", content: manifestText }];
    for (const name of [...new Set(fileNames)]) {
      files.push(await fetchFilePayload(`plugins/${entry.id}`, name));
    }
    return files;
  };
  return {
    manifest,
    download,
    complete: async (grant, claim) => installPluginFiles(manifest.id, await download(), grant, "user", claim),
  };
}
