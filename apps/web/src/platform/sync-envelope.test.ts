import { describe, expect, test } from "bun:test";
import { BLOB_UPLOAD_ID_PATTERN } from "@read-aware/core";
import {
  BLOB_CHUNK_BYTES,
  DEFAULT_KDF_PARAMS,
  blobContentDigest,
  blobPartCount,
  blobUploadId,
  decodeBlobHead,
  decodeEventBody,
  deriveMasterKey,
  encodeBlobDescriptor,
  encodeEventBody,
  eventBodyBlobKey,
  fromBase64,
  makeKeyCheck,
  newKdfSalt,
  openBlob,
  openBlobPart,
  openEvent,
  openEventEnvelope,
  sealBlob,
  sealBlobPart,
  sealEvent,
  sealEventReference,
  toBase64,
  verifyKeyCheck,
  type PlainEvent,
} from "./sync-envelope";

/** Fast KDF for tests only — production uses DEFAULT_KDF_PARAMS. */
const TEST_KDF = { algo: "argon2id", t: 1, m: 16, p: 1 } as const;

const key = deriveMasterKey("正确的 passphrase", "c2FsdHNhbHRzYWx0c2FsdA==", TEST_KDF);

function event(overrides: Partial<PlainEvent> = {}): PlainEvent {
  return {
    id: "evt-1",
    type: "highlight.created",
    hlc: { wallMs: 1_700_000_000_000, counter: 3, deviceId: "device-a" },
    aggregateType: "highlight",
    aggregateId: "h1",
    origin: "user",
    createdAt: "2026-08-13T00:00:00.000Z",
    payload: { highlightId: "h1", bookId: "b1", text: "恐惧是思维杀手" },
    ...overrides,
  };
}

describe("event envelope", () => {
  test("round trips the full event, CJK payload included", () => {
    const sealed = sealEvent(key, event());
    expect(openEvent(key, sealed)).toEqual(event());
  });

  test("the clear part reveals nothing that describes behavior", () => {
    const sealed = sealEvent(key, event());
    const clear = JSON.stringify(sealed);
    // Only id + hlc + nonce + ciphertext cross in the clear.
    expect(Object.keys(sealed).sort()).toEqual(["ciphertext", "hlc", "id", "nonce", "v"]);
    expect(clear).not.toContain("highlight");
    expect(clear).not.toContain("bookId");
  });

  test("sealing the same event twice never reuses a nonce or ciphertext", () => {
    const a = sealEvent(key, event());
    const b = sealEvent(key, event());
    expect(a.nonce).not.toBe(b.nonce);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    // Both still open.
    expect(openEvent(key, a)).toEqual(openEvent(key, b));
  });

  test("a flipped ciphertext byte fails loudly, not garbled", () => {
    const sealed = sealEvent(key, event());
    const bytes = fromBase64(sealed.ciphertext);
    bytes[0] ^= 0x01;
    expect(() => openEvent(key, { ...sealed, ciphertext: toBase64(bytes) })).toThrow();
  });

  test("ciphertext grafted onto another event's identity is rejected (AAD)", () => {
    const sealed = sealEvent(key, event());
    // A malicious relay replays the ciphertext under a different id...
    expect(() => openEvent(key, { ...sealed, id: "evt-2" })).toThrow();
    // ...or under a different position in the log.
    expect(() => openEvent(key, { ...sealed, hlc: { ...sealed.hlc, wallMs: sealed.hlc.wallMs + 1 } })).toThrow();
  });

  test("the wrong key opens nothing", () => {
    const other = deriveMasterKey("另一个 passphrase", "c2FsdHNhbHRzYWx0c2FsdA==", TEST_KDF);
    expect(() => openEvent(other, sealEvent(key, event()))).toThrow();
  });

  test("an unknown envelope version is refused before any crypto runs", () => {
    const sealed = sealEvent(key, event());
    expect(() => openEvent(key, { ...sealed, v: 3 as unknown as 1 })).toThrow(/version/);
  });
});

describe("event body reference (event envelope v2)", () => {
  const big = event({ payload: { text: "很长的一段回答".repeat(10_000) } });
  const reference = { blobKey: eventBodyBlobKey(big.id), byteSize: encodeEventBody(big).length };

  test("a reference record names the body blob, and the body opens back to the event", () => {
    const record = sealEventReference(key, big, reference);
    expect(record).toMatchObject({ id: big.id, hlc: big.hlc, v: 2 });
    expect(JSON.stringify(record).length).toBeLessThan(400);
    const opened = openEventEnvelope(key, record);
    expect(opened).toEqual({ kind: "reference", reference });
    const body = openBlob(key, reference.blobKey, sealBlob(key, reference.blobKey, encodeEventBody(big)));
    expect(decodeEventBody(record, reference, body)).toEqual(big);
    // A v1 record opens through the same entry point.
    expect(openEventEnvelope(key, sealEvent(key, big))).toEqual({ kind: "event", event: big });
  });

  test("the body blob key is a valid relay key derived from the id alone", () => {
    expect(eventBodyBlobKey("evt-1")).toMatch(/^eventbody:[0-9a-f]{64}$/);
    expect(eventBodyBlobKey("evt-1")).toBe(eventBodyBlobKey("evt-1"));
    expect(eventBodyBlobKey("evt-2")).not.toBe(eventBodyBlobKey("evt-1"));
  });

  test("a client that cannot fetch bodies refuses a reference instead of merging it", () => {
    expect(() => openEvent(key, sealEventReference(key, big, reference))).toThrow(/body blob/);
  });

  test("a reference grafted onto another identity, or relabelled as v1, is rejected", () => {
    const record = sealEventReference(key, big, reference);
    expect(() => openEventEnvelope(key, { ...record, id: "evt-2" })).toThrow();
    expect(() => openEventEnvelope(key, { ...record, v: 1 })).toThrow();
  });

  test("a body that belongs to another event, or the wrong length, is rejected", () => {
    const other = event({ id: "evt-2", payload: { text: "另一条" } });
    const record = sealEventReference(key, big, reference);
    const otherBody = encodeEventBody(other);
    expect(() => decodeEventBody(record, { ...reference, byteSize: otherBody.length }, otherBody)).toThrow(/identity/);
    expect(() => decodeEventBody(record, { ...reference, byteSize: 1 }, encodeEventBody(big))).toThrow(/reference/);
  });

  test("a reference must name the body key its id derives", () => {
    const record = sealEventReference(key, big, { ...reference, blobKey: eventBodyBlobKey("evt-2") });
    expect(() => openEventEnvelope(key, record)).toThrow(/malformed/);
  });
});

describe("blob envelope", () => {
  const bytes = new TextEncoder().encode("PK\x03\x04 fake epub bytes 中文内容");

  test("round trips bytes under the blob's key identity", () => {
    const wire = sealBlob(key, "bookfile:b1", bytes);
    expect(openBlob(key, "bookfile:b1", wire)).toEqual(bytes);
    // Sealed form shares no bytes with the plaintext beyond chance.
    expect(wire.length).toBeGreaterThan(bytes.length);
  });

  test("ciphertext served back under a different blob key is rejected", () => {
    const wire = sealBlob(key, "bookfile:b1", bytes);
    expect(() => openBlob(key, "bookfile:b2", wire)).toThrow();
  });

  test("tampered bytes are rejected", () => {
    const wire = sealBlob(key, "bookfile:b1", bytes);
    wire[wire.length - 1] ^= 0x01;
    expect(() => openBlob(key, "bookfile:b1", wire)).toThrow();
  });

  test("bytes sealed under another key are refused as this envelope's, not a transfer failure", () => {
    const wire = sealBlob(new Uint8Array(32).fill(7), "bookfile:b1", bytes);
    expect(() => openBlob(key, "bookfile:b1", wire)).toThrow(/^sync envelope: .*does not open with this key/);
  });

  test("an unrecognized version byte is refused", () => {
    const wire = sealBlob(key, "bookfile:b1", bytes);
    wire[0] = 9;
    expect(() => openBlob(key, "bookfile:b1", wire)).toThrow(/unrecognized/);
  });
});

describe("chunked blob envelope (v2)", () => {
  // Big enough to split without paying 16MB of test time: pretend-chunking is
  // NOT used — real BLOB_CHUNK_BYTES splits a 20MB plaintext into 3 parts.
  const plain = new Uint8Array(2 * BLOB_CHUNK_BYTES + 1234).map((_, i) => i % 251);

  const sealAll = (blobKey: string) => {
    const parts = blobPartCount(plain.length);
    return Array.from({ length: parts }, (_, i) =>
      sealBlobPart(key, blobKey, i, parts, plain.subarray(i * BLOB_CHUNK_BYTES, (i + 1) * BLOB_CHUNK_BYTES)),
    );
  };

  test("split, seal, reassemble round-trips the plaintext", () => {
    const parts = blobPartCount(plain.length);
    expect(parts).toBe(3);
    const opened = sealAll("bookfile:big").map((wire, i) => openBlobPart(key, "bookfile:big", i, parts, wire));
    const joined = new Uint8Array(plain.length);
    let offset = 0;
    for (const chunk of opened) {
      joined.set(chunk, offset);
      offset += chunk.length;
    }
    expect(joined).toEqual(plain);
  });

  test("a part replayed at a different index is rejected (AAD binds position)", () => {
    const wires = sealAll("bookfile:big");
    expect(() => openBlobPart(key, "bookfile:big", 1, 3, wires[0])).toThrow();
  });

  test("a part under a different declared total is rejected (AAD binds count)", () => {
    const wires = sealAll("bookfile:big");
    expect(() => openBlobPart(key, "bookfile:big", 0, 2, wires[0])).toThrow();
  });

  test("a part served under another blob key is rejected", () => {
    const wires = sealAll("bookfile:big");
    expect(() => openBlobPart(key, "bookfile:other", 0, 3, wires[0])).toThrow(/^sync envelope: /);
  });

  test("descriptor round-trips and discriminates from v1", () => {
    expect(decodeBlobHead(encodeBlobDescriptor(3))).toEqual({ format: "v2", partCount: 3 });
    const v1 = sealBlob(key, "bookfile:b1", new Uint8Array([1, 2, 3]));
    expect(decodeBlobHead(v1)).toEqual({ format: "v1" });
  });

  test("descriptor with a zero or absurd part count is refused", () => {
    expect(() => decodeBlobHead(encodeBlobDescriptor(0))).toThrow(/unrecognized/);
    expect(() => decodeBlobHead(encodeBlobDescriptor(1_000_000))).toThrow(/unrecognized/);
    expect(() => decodeBlobHead(new Uint8Array([7, 7, 7]))).toThrow(/unrecognized/);
  });
});

describe("chunked upload id", () => {
  const digest = blobContentDigest(new Uint8Array([1, 2, 3]));
  const id = blobUploadId(key, "bookfile:big", 3, BLOB_CHUNK_BYTES, digest);

  test("the same content in the same layout gets the same id, in the shape the relay accepts", () => {
    expect(blobUploadId(key, "bookfile:big", 3, BLOB_CHUNK_BYTES, digest)).toBe(id);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(BLOB_UPLOAD_ID_PATTERN.test(id)).toBe(true);
  });

  test("other content, another layout, another key or another account each get another id", () => {
    const other = deriveMasterKey("另一个口令", "c2FsdHNhbHRzYWx0c2FsdA==", TEST_KDF);
    const ids = [
      blobUploadId(key, "bookfile:big", 3, BLOB_CHUNK_BYTES, blobContentDigest(new Uint8Array([1, 2, 4]))),
      blobUploadId(key, "bookfile:big", 4, BLOB_CHUNK_BYTES, digest),
      blobUploadId(key, "bookfile:big", 3, BLOB_CHUNK_BYTES / 2, digest),
      blobUploadId(key, "bookfile:other", 3, BLOB_CHUNK_BYTES, digest),
      blobUploadId(other, "bookfile:big", 3, BLOB_CHUNK_BYTES, digest),
    ];
    expect(new Set([id, ...ids]).size).toBe(ids.length + 1);
  });
});

describe("passphrase derivation", () => {
  test("same passphrase + salt + params ⇒ same key on every device", () => {
    const salt = newKdfSalt();
    const a = deriveMasterKey("鲸鱼在唱歌", salt, TEST_KDF);
    const b = deriveMasterKey("鲸鱼在唱歌", salt, TEST_KDF);
    expect(toBase64(a)).toBe(toBase64(b));
    expect(a.length).toBe(32);
  });

  test("salt and passphrase both change the key", () => {
    const salt = newKdfSalt();
    const base = deriveMasterKey("鲸鱼在唱歌", salt, TEST_KDF);
    expect(toBase64(deriveMasterKey("鲸鱼在唱歌", newKdfSalt(), TEST_KDF))).not.toBe(toBase64(base));
    expect(toBase64(deriveMasterKey("鲸鱼在唱歌。", salt, TEST_KDF))).not.toBe(toBase64(base));
  });

  test("NFKC normalization: composed and decomposed input derive the same key", () => {
    const salt = newKdfSalt();
    const composed = "café";
    const decomposed = "café";
    expect(composed).not.toBe(decomposed);
    expect(toBase64(deriveMasterKey(composed, salt, TEST_KDF))).toBe(
      toBase64(deriveMasterKey(decomposed, salt, TEST_KDF)),
    );
  });

  test("production defaults are the OWASP argon2id profile", () => {
    expect(DEFAULT_KDF_PARAMS).toEqual({ algo: "argon2id", t: 2, m: 19_456, p: 1 });
  });
});

describe("key check", () => {
  test("verifies the right key and rejects a wrong one without throwing", () => {
    const check = makeKeyCheck(key);
    expect(verifyKeyCheck(key, check)).toBe(true);
    const wrong = deriveMasterKey("打错了", "c2FsdHNhbHRzYWx0c2FsdA==", TEST_KDF);
    expect(verifyKeyCheck(wrong, check)).toBe(false);
    expect(verifyKeyCheck(key, "v1:not-base64!!!")).toBe(false);
    expect(verifyKeyCheck(key, "v9:whatever")).toBe(false);
  });

  test("two checks for the same key differ (fresh nonce) but both verify", () => {
    const a = makeKeyCheck(key);
    const b = makeKeyCheck(key);
    expect(a).not.toBe(b);
    expect(verifyKeyCheck(key, a)).toBe(true);
    expect(verifyKeyCheck(key, b)).toBe(true);
  });
});
