/**
 * The recovery key: an account's E2E master key, written for people
 * (docs/architecture/sync-engine.md, "Recovery key").
 *
 * The master key is what the passphrase derives (Argon2id over the account's
 * salt). Writing the key itself down is therefore a second way into the same
 * account: a device that has the recovery key needs no passphrase, and the
 * account's published key check verifies it exactly as it verifies a derived
 * key. Nothing about the account changes — no key wrapping, no new server
 * state — so every account that already exists can save one.
 *
 * Format, version 1 — 55 symbols of Crockford base32 in 11 groups of 5:
 *
 *     1XXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXCC
 *
 *   - symbol 0: the format version (`1`);
 *   - symbols 1–52: the 32-byte key, most significant bit first (256 bits in
 *     52 × 5 = 260; the last 4 bits are zero);
 *   - symbols 53–54: a check value, the version and key symbols read as one
 *     base-32 number modulo the prime 1021, in two symbols.
 *
 * The check catches typos before any cryptography runs, and catches the
 * common ones always: 1021 is prime and does not divide 32, so changing ANY
 * one symbol (or the check itself), or swapping two adjacent key symbols,
 * changes the value modulo 1021. A key that passes the check but is not this
 * account's still fails the key check afterwards.
 *
 * Crockford's alphabet has no I, L, O or U, and its decoding rules read
 * I and L as 1 and O as 0, so a key copied by hand from paper still parses.
 * Input is also case-, space- and dash-insensitive, and NFKC folds the
 * full-width letters an East Asian IME produces.
 *
 * Pure functions over bytes, like the envelope module next door.
 */
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

/** The format this build writes and reads. */
export const RECOVERY_KEY_VERSION = 1;

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const KEY_BYTES = 32;
const KEY_SYMBOLS = Math.ceil((KEY_BYTES * 8) / 5); // 52
const CHECK_MODULUS = 1021;
const CHECK_SYMBOLS = 2;
/** Version + key + check. */
export const RECOVERY_KEY_SYMBOLS = 1 + KEY_SYMBOLS + CHECK_SYMBOLS; // 55
const GROUP = 5;

/** Why a typed recovery key was refused before any key check ran. */
export type InvalidRecoveryKeyReason =
  /** Too few or too many symbols: part of it is missing or doubled. */
  | "length"
  /** A character that is not in the alphabet (after folding I/L/O). */
  | "characters"
  /** Well formed, but the check value disagrees: a typo. */
  | "checksum"
  /** Well formed and checked, but written by a newer format. */
  | "version";

export class InvalidRecoveryKeyError extends Error {
  constructor(readonly reason: InvalidRecoveryKeyReason) {
    super(`recovery key: ${reason}`);
    this.name = "InvalidRecoveryKeyError";
  }
}

const SYMBOL_VALUE = new Map<string, number>(ALPHABET.split("").map((symbol, value) => [symbol, value]));
// Crockford's decoding aliases: the letters a hand-copied key most often
// mistakes for digits.
SYMBOL_VALUE.set("O", 0);
SYMBOL_VALUE.set("I", 1);
SYMBOL_VALUE.set("L", 1);

/** Separators a reader may type or paste between groups: spaces, hyphens and dashes. */
const SEPARATORS = /[\s\-_.‐‑‒–—―−]/gu;

function checkValue(symbols: readonly number[]): number {
  let value = 0;
  for (const symbol of symbols) value = (value * 32 + symbol) % CHECK_MODULUS;
  return value;
}

function bytesToSymbols(bytes: Uint8Array): number[] {
  const symbols: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      symbols.push((buffer >> bits) & 31);
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) symbols.push((buffer << (5 - bits)) & 31);
  return symbols;
}

/** The bytes `symbols` encode, or null when the padding bits are not zero. */
function symbolsToBytes(symbols: readonly number[]): Uint8Array | null {
  const bytes = new Uint8Array(KEY_BYTES);
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const symbol of symbols) {
    buffer = (buffer << 5) | symbol;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[index++] = (buffer >> bits) & 255;
    }
    buffer &= (1 << bits) - 1;
  }
  return index === KEY_BYTES && buffer === 0 ? bytes : null;
}

/** The recovery key for a 32-byte master key, grouped for reading aloud and copying. */
export function encodeRecoveryKey(masterKey: Uint8Array): string {
  if (masterKey.length !== KEY_BYTES) {
    throw new Error(`recovery key: a master key is ${KEY_BYTES} bytes, got ${masterKey.length}`);
  }
  const data = [RECOVERY_KEY_VERSION, ...bytesToSymbols(masterKey)];
  const check = checkValue(data);
  const symbols = [...data, check >> 5, check & 31];
  const text = symbols.map((value) => ALPHABET[value]).join("");
  const groups: string[] = [];
  for (let start = 0; start < text.length; start += GROUP) groups.push(text.slice(start, start + GROUP));
  return groups.join("-");
}

/**
 * The master key a typed or pasted recovery key holds. Throws
 * `InvalidRecoveryKeyError` for anything that is not a well-formed key of a
 * known version; whether it opens THIS account is the key check's question.
 */
export function parseRecoveryKey(input: string): Uint8Array {
  const compact = input.normalize("NFKC").toUpperCase().replace(SEPARATORS, "");
  const symbols: number[] = [];
  for (const character of compact) {
    const value = SYMBOL_VALUE.get(character);
    if (value === undefined) throw new InvalidRecoveryKeyError("characters");
    symbols.push(value);
  }
  if (symbols.length !== RECOVERY_KEY_SYMBOLS) throw new InvalidRecoveryKeyError("length");
  const data = symbols.slice(0, 1 + KEY_SYMBOLS);
  const [high, low] = symbols.slice(1 + KEY_SYMBOLS);
  if (checkValue(data) !== high! * 32 + low!) throw new InvalidRecoveryKeyError("checksum");
  if (data[0] !== RECOVERY_KEY_VERSION) throw new InvalidRecoveryKeyError("version");
  const key = symbolsToBytes(data.slice(1));
  // Non-zero padding passes the check only when written that way on
  // purpose; this build never writes it, so it is not a key it wrote.
  if (!key) throw new InvalidRecoveryKeyError("checksum");
  return key;
}

/**
 * A short, one-way name for a master key: which key a saved recovery kit
 * holds, without holding the key. HKDF under its own label, so it reveals
 * nothing about the key or anything else derived from it.
 */
export function recoveryKeyId(masterKey: Uint8Array): string {
  return bytesToHex(hkdf(sha256, masterKey, undefined, new TextEncoder().encode("ra-recovery-kit:v1"), 8));
}
