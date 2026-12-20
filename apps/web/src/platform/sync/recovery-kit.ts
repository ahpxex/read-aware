/**
 * The recovery kit's state on this device: whether a master key is here to
 * write down, the recovery key itself on request, and whether the kit for
 * that key has been kept (docs/architecture/sync-engine.md, "Recovery key").
 *
 * Where "kept" lives — a ROAMING preference, not a device-local one. Keeping
 * the kit is a fact about the reader and the account's key, not about the
 * device it happened on: the kit saved on the laptop is the same kit the
 * phone would offer, so the phone must not keep asking for it. The record
 * rides the `preference.changed` path (roaming-preferences.ts), last writer
 * wins, end-to-end encrypted like every other event. It names the key it
 * belongs to by `recoveryKeyId` — a one-way HKDF label, never the key — so a
 * library that moves to another account (another key) reads as "not kept"
 * again instead of inheriting the old account's answer, and the plaintext
 * local event log never holds anything that opens the account.
 *
 * Framework-free: the settings hook mirrors it with `useSyncExternalStore`.
 */
import type { DomainActor } from "../domain-actor";
import { localKV, onLocalKVChange } from "../local-store";
import { getDurableSecret } from "../secret-store";
import { fromBase64 } from "../sync-envelope";
import { encodeRecoveryKey, recoveryKeyId } from "./recovery-key";
import { getSyncProfileSnapshot, subscribeSyncProfile } from "./sync-store";

/** The roaming KV entry (listed in roaming-preferences' policy table). */
export const RECOVERY_KIT_KV_KEY = "read-aware-recovery-kit";

/** How the reader kept the key: the kit file, or the key copied elsewhere (a password manager). */
export type RecoveryKitKeptVia = "file" | "copy";

type RecoveryKitRecord = { keyId: string; keptAt: string; via: RecoveryKitKeptVia };

export type RecoveryKitState = {
  /** A connected account's master key is on this device, so there is a key to keep. */
  available: boolean;
  /** When and how the kit for THIS key was kept, on any device; null when it never was. */
  kept: { at: string; via: RecoveryKitKeptVia } | null;
};

const NOTHING: RecoveryKitState = { available: false, kept: null };

/** The connected account's stored master key (base64), or null when sync is off on this device. */
function currentMasterKeyBase64(): string | null {
  const profile = getSyncProfileSnapshot();
  if (!profile?.syncEnabled || !profile.encryptionKeyRef) return null;
  return getDurableSecret("sync.master-key") || null;
}

function currentMasterKey(): Uint8Array | null {
  const base64 = currentMasterKeyBase64();
  return base64 ? fromBase64(base64) : null;
}

/** The id of the last key seen; snapshots run on every render, the HKDF need not. */
let keyIdMemo: { base64: string; keyId: string } | null = null;
function currentKeyId(): string | null {
  const base64 = currentMasterKeyBase64();
  if (!base64) return null;
  if (keyIdMemo?.base64 !== base64) keyIdMemo = { base64, keyId: recoveryKeyId(fromBase64(base64)) };
  return keyIdMemo.keyId;
}

function readRecord(raw: string | null): RecoveryKitRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<RecoveryKitRecord>;
    if (
      typeof parsed.keyId !== "string" ||
      typeof parsed.keptAt !== "string" ||
      (parsed.via !== "file" && parsed.via !== "copy")
    )
      return null;
    return { keyId: parsed.keyId, keptAt: parsed.keptAt, via: parsed.via };
  } catch {
    // Not written by this module (or a corrupt roamed value): treat as never
    // kept, which asks again — the safe direction for a recovery kit.
    return null;
  }
}

let cached: { keyId: string | null; raw: string | null; state: RecoveryKitState } | null = null;

/** One stable snapshot per (key, record) pair, as `useSyncExternalStore` requires. */
export function getRecoveryKitSnapshot(): RecoveryKitState {
  const keyId = currentKeyId();
  const raw = keyId ? localKV.getItem(RECOVERY_KIT_KV_KEY) : null;
  if (cached && cached.keyId === keyId && cached.raw === raw) return cached.state;
  let state = NOTHING;
  if (keyId) {
    const record = readRecord(raw);
    state = {
      available: true,
      kept: record && record.keyId === keyId ? { at: record.keptAt, via: record.via } : null,
    };
  }
  cached = { keyId, raw, state };
  return state;
}

/**
 * Changes to either input: the record (a local save, or a roamed one from
 * another device) and the connection (connecting writes the master key
 * before the profile, disconnecting removes it before the profile).
 */
export function subscribeRecoveryKit(listener: () => void): () => void {
  const stopRecord = onLocalKVChange((key) => {
    if (key === RECOVERY_KIT_KV_KEY) listener();
  });
  const stopProfile = subscribeSyncProfile(listener);
  return () => {
    stopRecord();
    stopProfile();
  };
}

/** The connected account's recovery key, for the kit file, the copy and the reveal. */
export function currentRecoveryKey(): string | null {
  const key = currentMasterKey();
  return key ? encodeRecoveryKey(key) : null;
}

/**
 * Record that the reader kept the current key. Rejects when the write fails
 * (the caller reports it); a missing key is a caller bug, not a no-op.
 */
export async function markRecoveryKitKept(
  via: RecoveryKitKeptVia,
  now: Date = new Date(),
  actor: DomainActor = "user",
): Promise<void> {
  const keyId = currentKeyId();
  if (!keyId) throw new Error("recovery kit: no connected account key on this device");
  const record: RecoveryKitRecord = { keyId, keptAt: now.toISOString(), via };
  await localKV.setItemAsync(RECOVERY_KIT_KV_KEY, JSON.stringify(record), actor);
}
