/**
 * E2E envelope for the sync relay (docs/architecture/sync-engine.md).
 *
 * The relay stores ciphertext only. The encrypted envelope covers EVERYTHING
 * that describes behavior — event type, aggregate, payload, timestamps —
 * because plaintext event types alone would hand the relay a complete timeline
 * of reading activity (docs/architecture/data-model.md). The clear fields are exactly
 * what routing needs: the event `id` (idempotency key) and the HLC stamp
 * (merge ordering, and the receiver must advance its clock BEFORE decrypting).
 *
 * The AAD binds each ciphertext to its clear identity, so a relay (or an
 * attacker holding relay data) cannot graft one event's ciphertext onto
 * another's id/stamp and replay it under a different position in the log.
 *
 * Pure functions over bytes — no IPC, no storage, no network — so every
 * property is testable directly. Key material never leaves the caller.
 */
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { randomBytes } from "@noble/ciphers/utils.js";
import { argon2id } from "@noble/hashes/argon2.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { HlcStamp, SealedEventWire, SyncKdfParams } from "@read-aware/core";

/** The full event wire shape (mirrors Rust `EventRow` camelCase serde). */
export type PlainEvent = {
  id: string;
  type: string;
  hlc: HlcStamp;
  schemaVersion?: number;
  aggregateType?: string;
  aggregateId?: string;
  actorId?: string;
  origin?: string;
  createdAt?: string;
  payload: unknown;
};

/**
 * What actually crosses the wire — the shared protocol shape from
 * @read-aware/core, so client and relay can never drift apart.
 */
export type SealedEvent = SealedEventWire;

const ENVELOPE_VERSION = 1 as const;
const NONCE_BYTES = 24;

const utf8 = (s: string) => new TextEncoder().encode(s);
const fromUtf8 = (b: Uint8Array) => new TextDecoder().decode(b);

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** The identity a sealed event is bound to; part of every event AAD. The
 *  version is part of it, so a record cannot be relabelled as the other kind. */
function eventAad(id: string, hlc: HlcStamp, version: number = ENVELOPE_VERSION): Uint8Array {
  return utf8(`ra-event:v${version}:${id}:${hlc.wallMs}:${hlc.counter}:${hlc.deviceId}`);
}

/** Refuse an event whose inner identity disagrees with the record it came in. */
function assertSealedIdentity(event: PlainEvent, sealed: Pick<SealedEvent, "id" | "hlc">): PlainEvent {
  if (
    event.id !== sealed.id ||
    event.hlc.wallMs !== sealed.hlc.wallMs ||
    event.hlc.counter !== sealed.hlc.counter ||
    event.hlc.deviceId !== sealed.hlc.deviceId
  ) {
    throw new Error("sync envelope: sealed identity does not match its contents");
  }
  return event;
}

/** Encrypt one event for the relay. */
export function sealEvent(key: Uint8Array, event: PlainEvent): SealedEvent {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = xchacha20poly1305(key, nonce, eventAad(event.id, event.hlc));
  return {
    id: event.id,
    hlc: event.hlc,
    v: ENVELOPE_VERSION,
    nonce: toBase64(nonce),
    ciphertext: toBase64(cipher.encrypt(utf8(JSON.stringify(event)))),
  };
}

/**
 * Decrypt one pulled event. Throws on tampering, on a ciphertext grafted onto
 * a different id/stamp (AAD mismatch), and on an envelope whose inner identity
 * disagrees with its clear routing fields — a seal this module never produced.
 */
export function openEvent(key: Uint8Array, sealed: SealedEvent): PlainEvent {
  // The version arrives off the wire; report whatever was actually sent.
  const version: unknown = sealed.v;
  if (version === EVENT_REFERENCE_VERSION) {
    throw new Error("sync envelope: this record refers to an event body blob; open it with openEventEnvelope");
  }
  if (version !== ENVELOPE_VERSION) {
    throw new Error(`sync envelope: unsupported event envelope version ${String(version)}`);
  }
  const cipher = xchacha20poly1305(key, fromBase64(sealed.nonce), eventAad(sealed.id, sealed.hlc));
  const event = JSON.parse(fromUtf8(cipher.decrypt(fromBase64(sealed.ciphertext)))) as PlainEvent;
  return assertSealedIdentity(event, sealed);
}

// ─── Events larger than one record (event envelope v2) ───────────────────────
//
// The relay keeps each record at or under SYNC_MAX_EVENT_BYTES. An event
// whose v1 seal is larger (an assistant reply quoting a chapter, a long
// highlight) is not trimmed or refused: its body rides as an ordinary sealed
// blob, and its mailbox record becomes a v2 REFERENCE — same clear id and
// stamp, so dedup, ordering, verification and the HLC receive rule are
// untouched — whose ciphertext names the blob. The receiver fetches and opens
// the body before the event goes anywhere near the store, so the log holds
// the same event on every device.
//
//   reference AAD:   ra-event:v2:<id>:<wallMs>:<counter>:<deviceId>
//   reference body:  {"blobKey": "eventbody:<sha256(id) hex>", "byteSize": n}
//   body blob:       the event's JSON, sealed like any blob under blobKey
//
// The blob's AAD binds it to its key, the key is derived from the event id,
// and the opened body must carry the record's id and stamp, so a body cannot
// be served under another event. A client that predates v2 refuses the record
// loudly (unsupported version) instead of merging anything.

const EVENT_REFERENCE_VERSION = 2 as const;

/** Where an event body lives: derived from the id (already clear on the
 *  wire), never from the content, and always a valid relay blob key. */
export function eventBodyBlobKey(eventId: string): string {
  return `eventbody:${bytesToHex(sha256(utf8(eventId)))}`;
}

/** The bytes sealed into an event body blob. */
export function encodeEventBody(event: PlainEvent): Uint8Array {
  return utf8(JSON.stringify(event));
}

export type EventBodyReference = { blobKey: string; byteSize: number };

/** Seal the small record that stands in for `event` in the mailbox. */
export function sealEventReference(
  key: Uint8Array,
  event: Pick<PlainEvent, "id" | "hlc">,
  reference: EventBodyReference,
): SealedEvent {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = xchacha20poly1305(key, nonce, eventAad(event.id, event.hlc, EVENT_REFERENCE_VERSION));
  return {
    id: event.id,
    hlc: event.hlc,
    v: EVENT_REFERENCE_VERSION,
    nonce: toBase64(nonce),
    ciphertext: toBase64(cipher.encrypt(utf8(JSON.stringify(reference)))),
  };
}

export type OpenedEventEnvelope =
  | { kind: "event"; event: PlainEvent }
  | { kind: "reference"; reference: EventBodyReference };

/** Open any event record: the event itself (v1), or where its body is (v2). */
export function openEventEnvelope(key: Uint8Array, sealed: SealedEvent): OpenedEventEnvelope {
  if (sealed.v !== EVENT_REFERENCE_VERSION) return { kind: "event", event: openEvent(key, sealed) };
  const cipher = xchacha20poly1305(
    key,
    fromBase64(sealed.nonce),
    eventAad(sealed.id, sealed.hlc, EVENT_REFERENCE_VERSION),
  );
  const reference = JSON.parse(fromUtf8(cipher.decrypt(fromBase64(sealed.ciphertext)))) as Partial<EventBodyReference>;
  if (
    typeof reference.blobKey !== "string" ||
    reference.blobKey !== eventBodyBlobKey(sealed.id) ||
    typeof reference.byteSize !== "number" ||
    !Number.isInteger(reference.byteSize) ||
    reference.byteSize <= 0
  ) {
    throw new Error("sync envelope: malformed event body reference");
  }
  return { kind: "reference", reference: { blobKey: reference.blobKey, byteSize: reference.byteSize } };
}

/** The event an opened body blob holds, checked against the record that named it. */
export function decodeEventBody(
  sealed: Pick<SealedEvent, "id" | "hlc">,
  reference: EventBodyReference,
  bytes: Uint8Array,
): PlainEvent {
  if (bytes.length !== reference.byteSize) {
    throw new Error("sync envelope: event body does not match its reference");
  }
  return assertSealedIdentity(JSON.parse(fromUtf8(bytes)) as PlainEvent, sealed);
}

// ─── Blobs (v1: whole) ───────────────────────────────────────────────────────
//
// Wire format: [version:1][nonce:24][ciphertext+tag]. Whole-blob AEAD for
// anything that fits one relay request (at or under BLOB_CHUNK_BYTES); larger
// blobs ride the chunked v2 format below. The AAD binds the ciphertext to its
// blob key, so relay data can't be served back under another key.

export function sealBlob(key: Uint8Array, blobKey: string, bytes: Uint8Array): Uint8Array {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = xchacha20poly1305(key, nonce, utf8(`ra-blob:v1:${blobKey}`));
  const sealed = cipher.encrypt(bytes);
  const out = new Uint8Array(1 + NONCE_BYTES + sealed.length);
  out[0] = ENVELOPE_VERSION;
  out.set(nonce, 1);
  out.set(sealed, 1 + NONCE_BYTES);
  return out;
}

export function openBlob(key: Uint8Array, blobKey: string, wire: Uint8Array): Uint8Array {
  if (wire.length < 1 + NONCE_BYTES || wire[0] !== ENVELOPE_VERSION) {
    throw new Error("sync envelope: unrecognized blob envelope");
  }
  const nonce = wire.subarray(1, 1 + NONCE_BYTES);
  const cipher = xchacha20poly1305(key, nonce, utf8(`ra-blob:v1:${blobKey}`));
  return decryptBlob(() => cipher.decrypt(wire.subarray(1 + NONCE_BYTES)), blobKey);
}

/**
 * Decrypt a blob or blob part, naming a refusal as this envelope's. A blob
 * that well-formed bytes fail to authenticate was sealed under another key or
 * altered after sealing; no retry changes either, so callers must be able to
 * tell it from a transfer that failed (the scheduler reads the
 * `sync envelope:` prefix as undecodable). The cipher's own message
 * ("invalid tag") carries no such meaning.
 */
function decryptBlob(decrypt: () => Uint8Array, blobKey: string): Uint8Array {
  try {
    return decrypt();
  } catch (error) {
    throw new Error(`sync envelope: blob "${blobKey}" does not open with this key`, { cause: error });
  }
}

// ─── Chunked blobs (v2) ──────────────────────────────────────────────────────
//
// The v1 whole-blob format caps a blob at whatever one HTTP request may carry
// (the Worker buffers the body; Cloudflare caps request bodies) — which made
// large books silently unsyncable. v2 splits the PLAINTEXT into fixed-size
// chunks and seals each one independently:
//
//   part wire:       [2][nonce:24][ciphertext+tag]
//   part AAD:        ra-blob:v2:<blobKey>:<index>:<partCount>
//   descriptor wire: [2][partCount:u32be]   (stored at the blob's main key)
//
// The AAD binds every part to its blob key, its position, AND the total part
// count — so relay data can't be served under another key, reordered,
// truncated, or extended without every decrypt failing. The descriptor itself
// is unauthenticated (5 clear bytes), but lying in it buys nothing: a wrong
// partCount changes every part's expected AAD and decryption refuses.
//
// The version byte doubles as the format discriminator on download: a v1 blob
// starts with 1 and opens whole; a chunked blob's main object starts with 2
// and tells the client how many parts to fetch.

/** Plaintext bytes per sealed part. Fixed — it participates in nothing
 *  cryptographic, but a stable size keeps re-uploads byte-identical. */
export const BLOB_CHUNK_BYTES = 8 * 1024 * 1024;
const BLOB_ENVELOPE_V2 = 2 as const;
/** Upper bound a client accepts from a descriptor (8 TiB of book is a lie). */
const MAX_BLOB_PARTS = 100_000;

function blobPartAad(blobKey: string, index: number, partCount: number): Uint8Array {
  return utf8(`ra-blob:v2:${blobKey}:${index}:${partCount}`);
}

/** How many parts a plaintext of `byteLength` splits into (at least 1). */
export function blobPartCount(byteLength: number): number {
  return Math.max(1, Math.ceil(byteLength / BLOB_CHUNK_BYTES));
}

/** Seal one chunk of a chunked blob. `chunk` must be the exact slice
 *  `plain[index * BLOB_CHUNK_BYTES ..]` — the AAD commits to its position. */
export function sealBlobPart(
  key: Uint8Array,
  blobKey: string,
  index: number,
  partCount: number,
  chunk: Uint8Array,
): Uint8Array {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = xchacha20poly1305(key, nonce, blobPartAad(blobKey, index, partCount));
  const sealed = cipher.encrypt(chunk);
  const out = new Uint8Array(1 + NONCE_BYTES + sealed.length);
  out[0] = BLOB_ENVELOPE_V2;
  out.set(nonce, 1);
  out.set(sealed, 1 + NONCE_BYTES);
  return out;
}

/** Open one part; throws on tampering, reordering, or a foreign key. */
export function openBlobPart(
  key: Uint8Array,
  blobKey: string,
  index: number,
  partCount: number,
  wire: Uint8Array,
): Uint8Array {
  if (wire.length < 1 + NONCE_BYTES || wire[0] !== BLOB_ENVELOPE_V2) {
    throw new Error("sync envelope: unrecognized blob part envelope");
  }
  const nonce = wire.subarray(1, 1 + NONCE_BYTES);
  const cipher = xchacha20poly1305(key, nonce, blobPartAad(blobKey, index, partCount));
  return decryptBlob(() => cipher.decrypt(wire.subarray(1 + NONCE_BYTES)), blobKey);
}

/** The 5-byte object stored at a chunked blob's main key. */
export function encodeBlobDescriptor(partCount: number): Uint8Array {
  const out = new Uint8Array(5);
  out[0] = BLOB_ENVELOPE_V2;
  new DataView(out.buffer).setUint32(1, partCount, false);
  return out;
}

/** Parse a main-key object: a part count for v2, "v1" for a whole-blob seal,
 *  or a thrown error for anything neither format produced. */
export function decodeBlobHead(wire: Uint8Array): { format: "v1" } | { format: "v2"; partCount: number } {
  if (wire.length >= 1 && wire[0] === ENVELOPE_VERSION) return { format: "v1" };
  if (wire.length === 5 && wire[0] === BLOB_ENVELOPE_V2) {
    const partCount = new DataView(wire.buffer, wire.byteOffset).getUint32(1, false);
    if (partCount >= 1 && partCount <= MAX_BLOB_PARTS) return { format: "v2", partCount };
  }
  throw new Error("sync envelope: unrecognized blob envelope");
}

/** A plaintext's content digest in the form the native blob registry keeps
 *  (lowercase hex sha256) — what names an upload of bytes held in memory. */
export function blobContentDigest(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

/**
 * The id of one chunked upload (core `BLOB_HEAD_STAGED_HEADER`): the relay
 * tags every part staged under it, so an interrupted upload resumes after the
 * leading parts that already carry it, and a commit refuses a run another
 * upload broke into.
 *
 * Sealing draws a fresh nonce per part, so parts of different plaintexts are
 * indistinguishable to the relay, and their AAD (key, index, count) matches
 * whenever the part count does: the id is what keeps a resumed upload from
 * mixing in parts of other content. It names exactly what makes two runs of
 * parts interchangeable — the blob key, the part layout (count and plaintext
 * bytes per part), the plaintext's digest and the account key — so the same
 * file uploaded again gets the same id and any change gets another. It is a
 * MAC under a key derived from the master key: the relay sees equal ids for
 * equal uploads and learns nothing about the content, not even its digest.
 */
export function blobUploadId(
  key: Uint8Array,
  blobKey: string,
  partCount: number,
  chunkBytes: number,
  contentDigest: string,
): string {
  const macKey = hkdf(sha256, key, undefined, utf8("ra-blob-upload:v1"), 32);
  const mac = hmac(sha256, macKey, utf8(`${blobKey}\n${partCount}\n${chunkBytes}\n${contentDigest}`));
  return bytesToHex(mac.subarray(0, 16));
}

// ─── Roaming secrets ─────────────────────────────────────────────────────────
//
// A credential that roams (an AI API key) is sealed with the master key
// BEFORE it enters the event log, so every copy at rest — the local
// append-only log, the relay's mailbox, the synced_preferences projection —
// holds only ciphertext. Devices sharing the passphrase open it at overlay
// time straight into their own OS-backed secret store; the plaintext never
// touches a queryable table. Wire format matches blobs:
// base64([version:1][nonce:24][ciphertext+tag]), AAD bound to the slot name
// so a sealed value cannot be replayed into a different secret.

export function sealSecret(key: Uint8Array, slot: string, value: string): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = xchacha20poly1305(key, nonce, utf8(`ra-secret:v1:${slot}`));
  const sealed = cipher.encrypt(utf8(value));
  const out = new Uint8Array(1 + NONCE_BYTES + sealed.length);
  out[0] = ENVELOPE_VERSION;
  out.set(nonce, 1);
  out.set(sealed, 1 + NONCE_BYTES);
  return toBase64(out);
}

export function openSecret(key: Uint8Array, slot: string, sealedBase64: string): string {
  const wire = fromBase64(sealedBase64);
  if (wire.length < 1 + NONCE_BYTES || wire[0] !== ENVELOPE_VERSION) {
    throw new Error("sync envelope: unrecognized secret envelope");
  }
  const nonce = wire.subarray(1, 1 + NONCE_BYTES);
  const cipher = xchacha20poly1305(key, nonce, utf8(`ra-secret:v1:${slot}`));
  return fromUtf8(cipher.decrypt(wire.subarray(1 + NONCE_BYTES)));
}

// ─── Passphrase → master key (Argon2id) ──────────────────────────────────────

/**
 * KDF parameters travel with the account (the relay stores them next to the
 * salt — neither is secret) so every device derives the same key and old
 * accounts keep working when the defaults move.
 */
export type KdfParams = SyncKdfParams;

/** OWASP's recommended Argon2id cost (19 MiB / t=2 / p=1), 2026 guidance. */
export const DEFAULT_KDF_PARAMS: KdfParams = { algo: "argon2id", t: 2, m: 19_456, p: 1 };

/** A fresh random KDF salt, minted once per account, base64. */
export function newKdfSalt(): string {
  return toBase64(randomBytes(16));
}

/**
 * Derive the 32-byte E2E master key from the user's passphrase. Deliberately
 * slow (memory-hard) — this is the offline-bruteforce defence; passphrase
 * STRENGTH is enforced by the connect UI, not here. NFKC so the same
 * passphrase typed on different platforms/IMEs derives the same key.
 */
export function deriveMasterKey(
  passphrase: string,
  saltBase64: string,
  params: KdfParams = DEFAULT_KDF_PARAMS,
): Uint8Array {
  if (params.algo !== "argon2id") {
    throw new Error(`sync envelope: unsupported kdf ${String(params.algo)}`);
  }
  return argon2id(utf8(passphrase.normalize("NFKC")), fromBase64(saltBase64), {
    t: params.t,
    m: params.m,
    p: params.p,
    dkLen: 32,
  });
}

// ─── Key check ───────────────────────────────────────────────────────────────
//
// A tiny sealed constant published to the relay next to the salt. A new device
// verifies the typed passphrase against it BEFORE pulling the whole log —
// turning "wrong passphrase" from a thousand decrypt failures into one crisp
// prompt. Reveals nothing: it is a ciphertext under the same AEAD as the data.

const KEY_CHECK_PLAINTEXT = "read-aware-key-check";

export function makeKeyCheck(key: Uint8Array): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = xchacha20poly1305(key, nonce, utf8("ra-keycheck:v1"));
  const sealed = cipher.encrypt(utf8(KEY_CHECK_PLAINTEXT));
  const out = new Uint8Array(NONCE_BYTES + sealed.length);
  out.set(nonce, 0);
  out.set(sealed, NONCE_BYTES);
  return `v1:${toBase64(out)}`;
}

export function verifyKeyCheck(key: Uint8Array, check: string): boolean {
  if (!check.startsWith("v1:")) return false;
  try {
    const wire = fromBase64(check.slice(3));
    const cipher = xchacha20poly1305(key, wire.subarray(0, NONCE_BYTES), utf8("ra-keycheck:v1"));
    return fromUtf8(cipher.decrypt(wire.subarray(NONCE_BYTES))) === KEY_CHECK_PLAINTEXT;
  } catch {
    return false;
  }
}
