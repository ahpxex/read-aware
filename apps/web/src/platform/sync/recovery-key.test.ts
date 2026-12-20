import { describe, expect, test } from "bun:test";
import {
  encodeRecoveryKey,
  InvalidRecoveryKeyError,
  parseRecoveryKey,
  RECOVERY_KEY_SYMBOLS,
  recoveryKeyId,
  type InvalidRecoveryKeyReason,
} from "./recovery-key";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A deterministic, non-trivial key: every byte differs. */
const KEY = Uint8Array.from({ length: 32 }, (_, index) => (index * 37 + 11) & 255);

function reasonOf(input: string): InvalidRecoveryKeyReason | null {
  try {
    parseRecoveryKey(input);
    return null;
  } catch (error) {
    if (error instanceof InvalidRecoveryKeyError) return error.reason;
    throw error;
  }
}

/** The key with symbol `index` (separators not counted) replaced by `symbol`. */
function withSymbol(key: string, index: number, symbol: string): string {
  const compact = key.replaceAll("-", "");
  return compact.slice(0, index) + symbol + compact.slice(index + 1);
}

describe("recovery key", () => {
  test("is 55 symbols in eleven groups of five, version first", () => {
    const key = encodeRecoveryKey(KEY);
    expect(key).toMatch(/^1[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{5}){10}$/);
    expect(key.replaceAll("-", "")).toHaveLength(RECOVERY_KEY_SYMBOLS);
  });

  test("round-trips the master key", () => {
    expect(parseRecoveryKey(encodeRecoveryKey(KEY))).toEqual(KEY);
    for (const fill of [0, 255]) {
      const edge = new Uint8Array(32).fill(fill);
      expect(parseRecoveryKey(encodeRecoveryKey(edge))).toEqual(edge);
    }
    for (let run = 0; run < 50; run += 1) {
      const random = crypto.getRandomValues(new Uint8Array(32));
      expect(parseRecoveryKey(encodeRecoveryKey(random))).toEqual(random);
    }
  });

  test("refuses a key that is not 32 bytes", () => {
    expect(() => encodeRecoveryKey(new Uint8Array(16))).toThrow(/32 bytes/);
  });

  test("reads lower case, spaces, missing or extra dashes, line breaks and full-width input", () => {
    const key = encodeRecoveryKey(KEY);
    const variants = [
      key.toLowerCase(),
      key.replaceAll("-", " "),
      key.replaceAll("-", ""),
      ` ${key.replaceAll("-", " - ")}\n`,
      key.replaceAll("-", "\n"),
      key.replaceAll("-", "–"),
      // What a Chinese or Japanese IME types: full-width letters and dashes.
      key
        .split("")
        .map((char) => (char === "-" ? "－" : String.fromCodePoint(char.codePointAt(0)! + 0xfee0)))
        .join(""),
    ];
    for (const variant of variants) expect(parseRecoveryKey(variant)).toEqual(KEY);
  });

  test("reads O as zero and I or L as one, as a key copied by hand from paper is", () => {
    // 0x08 leads with the symbol 1; the zero bytes after it are all 0s.
    const sparse = new Uint8Array(32);
    sparse[0] = 0x08;
    const key = encodeRecoveryKey(sparse);
    expect(key.startsWith("110")).toBe(true);
    expect(parseRecoveryKey(key.replaceAll("0", "O"))).toEqual(sparse);
    expect(parseRecoveryKey(key.replaceAll("1", "I"))).toEqual(sparse);
    expect(parseRecoveryKey(key.replaceAll("1", "l"))).toEqual(sparse);
  });

  test("catches every single-symbol typo before any key check", () => {
    const key = encodeRecoveryKey(KEY);
    for (let index = 0; index < RECOVERY_KEY_SYMBOLS; index += 1) {
      const original = key.replaceAll("-", "")[index]!;
      for (const symbol of ALPHABET) {
        if (symbol === original) continue;
        expect(reasonOf(withSymbol(key, index, symbol))).not.toBeNull();
      }
    }
  });

  test("catches two neighbouring symbols typed the wrong way round", () => {
    const key = encodeRecoveryKey(KEY);
    const compact = key.replaceAll("-", "");
    // Within the version and key symbols, where the check guarantees it.
    for (let index = 0; index < RECOVERY_KEY_SYMBOLS - 3; index += 1) {
      const [a, b] = [compact[index]!, compact[index + 1]!];
      if (a === b) continue;
      const swapped = compact.slice(0, index) + b + a + compact.slice(index + 2);
      expect(reasonOf(swapped)).toBe("checksum");
    }
  });

  test("names what is wrong with a malformed key", () => {
    const key = encodeRecoveryKey(KEY);
    expect(reasonOf(key.slice(0, -1))).toBe("length");
    expect(reasonOf(`${key}0`)).toBe("length");
    expect(reasonOf("")).toBe("length");
    // U is outside the alphabet, so is punctuation that is not a separator.
    expect(reasonOf(withSymbol(key, 10, "U"))).toBe("characters");
    expect(reasonOf(withSymbol(key, 10, "*"))).toBe("characters");
    expect(reasonOf(withSymbol(key, 10, key.replaceAll("-", "")[10] === "Z" ? "Y" : "Z"))).toBe("checksum");
  });

  test("refuses a well-formed key of a version this build does not know", () => {
    // Re-encode the same key symbols under version 2 with a correct check.
    const compact = encodeRecoveryKey(KEY).replaceAll("-", "");
    const data = ["2", ...compact.slice(1, 53).split("")].map((symbol) => ALPHABET.indexOf(symbol));
    let check = 0;
    for (const value of data) check = (check * 32 + value) % 1021;
    const future = data.map((value) => ALPHABET[value]).join("") + ALPHABET[check >> 5]! + ALPHABET[check & 31]!;
    expect(reasonOf(future)).toBe("version");
  });

  test("has a stable one-way id per key", () => {
    expect(recoveryKeyId(KEY)).toMatch(/^[0-9a-f]{16}$/);
    expect(recoveryKeyId(KEY)).toBe(recoveryKeyId(KEY.slice()));
    expect(recoveryKeyId(KEY)).not.toBe(recoveryKeyId(new Uint8Array(32)));
    expect(encodeRecoveryKey(KEY)).not.toContain(recoveryKeyId(KEY).toUpperCase());
  });
});
