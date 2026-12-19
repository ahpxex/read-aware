/**
 * The credential seam — encrypted at rest, reachable only over IPC.
 *
 * Shaped exactly like `localKV` and for the same reason: the config readers
 * (`getAIConfig`) are synchronous and are called per request by the agent
 * runtime, so values are hydrated once before the app module graph evaluates
 * and read from memory afterwards. Writes update the snapshot immediately and
 * persist through IPC.
 *
 * This replaces a plain `localStorage` slot, which was readable by any script
 * in the webview realm — every installed plugin included — and made "keep the
 * secret out of SQLite" exactly backwards. Storage now lives behind
 * `secrets.rs` (AES-256-GCM with a separate `0600` key file); read its header
 * for why the OS keychain is deliberately not used.
 */
import { runDomainWrite, runObservedDomainWrite } from "./domain-write-gate";
import { invoke } from "./ipc";
import { errorCode, type EventOrigin } from "@read-aware/core";
import { emitAppEvent } from "./app-events";
import { isTauri } from "./environment";
import { createLogger } from "./logger";
import { KVWriteQueue, type KVCommit, type KVWriteOrigin } from "./kv-write-queue";

import {
  saveActorSource,
  actorOrigin,
  causalActor,
  copyEventCause,
  stampEventCause,
  type DomainActor,
} from "./domain-actor";

const log = createLogger("secrets");

/**
 * Secrets the app stores — two audited families. The `ai-api-key` family:
 * the legacy single slot plus one slot per model provider (`ai-api-key.<provider>`)
 * and per web retrieval provider (`ai-api-key.search.<provider>`),
 * so switching providers never clobbers another provider's key. The `sync.`
 * family: the relay session token and the passphrase-derived E2E master key
 * (base64) — the "encryption_key_ref" that `sync_profile` points at. SQLite
 * stores only sealed values, never this plaintext key material. Hydration discovers live
 * slots by prefix (`secret_keys`); plugin credentials go through their own
 * async helpers below and never enter this snapshot.
 */
export type SecretKey = "ai-api-key" | `ai-api-key.${string}` | "sync.session" | "sync.master-key";
const SECRET_PREFIXES = ["ai-api-key", "sync."] as const;

/** Where older builds kept the key in the clear; migrated away on first boot. */
const LEGACY_AI_KEY_STORAGE_KEY = "read-aware-ai-key";

const snapshot = new Map<SecretKey, string>();
let hydrated = false;
export type SecretCommit = { source: KVCommit["source"]; origin: EventOrigin | null };
type SecretCommitListener = (key: SecretKey, source: KVWriteOrigin, commit: SecretCommit) => void;
const commitListeners = new Set<SecretCommitListener>();
const writeListeners = new Set<(key: SecretKey, value: string | null) => void>();
/** Credential-policy boundary only: exact durable local values for sealing, never a public observer. */
export function onLocalSecretWrite(listener: (key: SecretKey, value: string | null) => void): () => void {
  writeListeners.add(listener);
  return () => writeListeners.delete(listener);
}
/** Host-only invalidation; values never leave the credential boundary. */
export function onSecretCommit(listener: SecretCommitListener): () => void {
  commitListeners.add(listener);
  return () => commitListeners.delete(listener);
}
function notifyCommit(key: SecretKey, source: KVWriteOrigin, commit: SecretCommit): void {
  for (const listener of [...commitListeners]) {
    try {
      listener(key, source, commit);
    } catch (error) {
      log.warn("Credential observer failed", error);
    }
  }
}
const writes = new KVWriteQueue({
  read: (key) => snapshot.get(key as SecretKey) ?? null,
  mirror: (key, value) => {
    if (value === null) snapshot.delete(key as SecretKey);
    else snapshot.set(key as SecretKey, value);
  },
  persist: (key, value, origin, actor) =>
    value === null
      ? invoke("secret_delete", {
          key,
          roam: origin === "local",
          source: origin === "local" ? saveActorSource(actor) : null,
        })
      : invoke("secret_set", {
          key,
          value,
          roam: origin === "local",
          source: origin === "local" ? saveActorSource(actor) : null,
        }),
  committed: (key, value, source) => {
    if (source !== "local") return;
    for (const listener of [...writeListeners]) {
      try {
        listener(key as SecretKey, value);
      } catch (error) {
        log.warn("Credential publication failed", error);
      }
    }
  },
  settled: (commit) => {
    const notice = copyEventCause(commit, { source: commit.source, origin: commit.actor });
    for (const { key } of commit.entries)
      notifyCommit(key as SecretKey, commit.source === "remote" ? "remote" : "local", notice);
  },
  failed: (key, error) => {
    if (errorCode(error) === "ui/superseded") {
      log.debug("Deferred stale credential overlay while local publication is pending");
      return;
    }
    log.error(`failed to persist "${key}"`, error);
    emitAppEvent("local-write-failed", { kind: "secret", code: errorCode(error) });
  },
});
export function afterSecretWrites<T>(operation: () => T | Promise<T>): Promise<T> {
  return isTauri() ? writes.afterPending(operation) : Promise.resolve().then(operation);
}

/** Wait for accepted credential writes and propagate their persistence failures. */
export async function flushSecretWrites(): Promise<void> {
  if (isTauri()) await writes.flush();
}

/**
 * Fill the in-memory snapshot, and move any key an older build left in
 * localStorage into the encrypted store. Local decryption only — no user
 * interaction, so boot can await it outright.
 */
export async function hydrateSecrets(): Promise<void> {
  if (!isTauri()) {
    hydrated = true;
    return;
  }
  try {
    // One-time move out of the webview-readable slot. The old copy is cleared
    // only after the encrypted write succeeds, so a failure here retries next
    // launch rather than losing the user's key.
    const legacy = localStorage.getItem(LEGACY_AI_KEY_STORAGE_KEY);
    if (legacy) {
      await runDomainWrite(() => invoke("secret_set", { key: "ai-api-key", value: legacy }));
      localStorage.removeItem(LEGACY_AI_KEY_STORAGE_KEY);
      log.info("moved the API key out of localStorage into encrypted storage");
    }
    for (const prefix of SECRET_PREFIXES) {
      const keys = await invoke<string[]>("secret_keys", { prefix });
      for (const key of keys) {
        // Per-key isolation: one unreadable secret (e.g. sealed under a lost
        // key file) must not abort loading every credential after it.
        try {
          const value = await invoke<string | null>("secret_get", { key });
          if (value) snapshot.set(key as SecretKey, value);
        } catch (error) {
          log.error(`"${key}" is unreadable; skipping`, error);
        }
      }
    }
  } catch (error) {
    log.error("hydrate failed; the app starts without stored credentials", error);
  }
  hydrated = true;
}

export function getSecret(key: SecretKey): string {
  if (!hydrated) {
    log.warn(`read of "${key}" before hydration; returning empty`);
  }
  return snapshot.get(key) ?? "";
}

/** A pending master-key edit must not seal durable credentials under an unsaved key. */
export function getDurableSecret(key: SecretKey): string {
  return writes.readDurable(key) ?? "";
}

export function setSecretAsync(
  key: SecretKey,
  value: string,
  source: KVWriteOrigin = "local",
  actor: DomainActor | null = null,
): Promise<void> {
  const cause = causalActor(actor ?? "system");
  if (isTauri())
    return runObservedDomainWrite(
      () => writes.write(key, value || null, source, cause),
      (error) => {
        log.warn("Credential write admission failed", error);
        emitAppEvent("local-write-failed", { kind: "secret", code: errorCode(error) });
      },
    );
  if (value) snapshot.set(key, value);
  else snapshot.delete(key);
  notifyCommit(key, source, stampEventCause({ source, origin: actor === null ? null : actorOrigin(actor) }, cause));
  return Promise.resolve();
}

export function deleteSecretAsync(
  key: SecretKey,
  source: KVWriteOrigin = "local",
  actor: DomainActor | null = null,
): Promise<void> {
  return setSecretAsync(key, "", source, actor);
}

export function setSecret(
  key: SecretKey,
  value: string,
  source: KVWriteOrigin = "local",
  actor: DomainActor | null = null,
): void {
  void setSecretAsync(key, value, source, actor);
}

/** Hydrated slot names under a prefix — never the values. */
export function listSecretSlots(prefix: string): SecretKey[] {
  return [...snapshot.keys()].filter((key) => key.startsWith(prefix));
}

export function deleteSecret(key: SecretKey, source: KVWriteOrigin = "local", actor: DomainActor | null = null): void {
  void deleteSecretAsync(key, source, actor);
}

// ─── Plugin-scoped secrets ───────────────────────────────────────────────────
//
// Same encrypted store, namespaced per plugin (`plugin.<id>.<key>`), but
// ASYNC and snapshot-free: plugin tokens are read at use time, not per
// request on the hot path. SQLite holds only sealed values; plaintext remains
// behind native IPC and the device-local encryption key.

function pluginSecretKey(pluginId: string, key: string): string {
  return `plugin.${pluginId}.${key}`;
}

/**
 * Plugin secret writes still on their way to the store, by stored key. A read
 * of the key waits for them, so it never returns a value older than one
 * already saved. Without this, a password field that saves on blur raced the
 * button that blurred it: WebDAV's Connect read the server password before
 * the save landed and probed without one.
 */
const pluginSecretWrites = new Map<string, Promise<void>>();

function trackPluginSecretWrite(storedKey: string, write: Promise<void>): Promise<void> {
  // The writer's caller reports its failure; a read only needs it to be over.
  const over = write.then(
    () => undefined,
    () => undefined,
  );
  const previous = pluginSecretWrites.get(storedKey);
  const settled = previous ? Promise.all([previous, over]).then(() => undefined) : over;
  pluginSecretWrites.set(storedKey, settled);
  void settled.then(() => {
    if (pluginSecretWrites.get(storedKey) === settled) pluginSecretWrites.delete(storedKey);
  });
  return write;
}

export async function getPluginSecret(pluginId: string, key: string): Promise<string | null> {
  if (!isTauri()) throw new Error("secrets require the desktop app");
  const storedKey = pluginSecretKey(pluginId, key);
  // A write that starts while this one is awaited is newer than the read.
  await pluginSecretWrites.get(storedKey);
  return (await invoke<string | null>("secret_get", { key: storedKey })) ?? null;
}

export async function setPluginSecret(
  pluginId: string,
  key: string,
  value: string,
  actor: DomainActor = "system",
): Promise<void> {
  if (!isTauri()) throw new Error("secrets require the desktop app");
  const cause = causalActor(actor);
  const storedKey = pluginSecretKey(pluginId, key);
  // Tracked before the first await, so a read issued right after this call waits.
  await trackPluginSecretWrite(
    storedKey,
    runDomainWrite(async () => {
      await invoke("secret_set", { key: storedKey, value });
      emitAppEvent("plugin-storage-changed", { pluginId }, cause);
    }),
  );
}

export async function deletePluginSecret(pluginId: string, key: string, actor: DomainActor = "system"): Promise<void> {
  if (!isTauri()) throw new Error("secrets require the desktop app");
  const cause = causalActor(actor);
  const storedKey = pluginSecretKey(pluginId, key);
  await trackPluginSecretWrite(
    storedKey,
    runDomainWrite(async () => {
      await invoke("secret_delete", { key: storedKey });
      emitAppEvent("plugin-storage-changed", { pluginId }, cause);
    }),
  );
}
