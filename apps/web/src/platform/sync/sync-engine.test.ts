import { beforeEach, describe, expect, test } from "bun:test";
import { SYNC_MAX_EVENT_BODY_BYTES } from "@read-aware/core";
import { deriveMasterKey, fromBase64, type PlainEvent } from "../sync-envelope";
import {
  establishEncryption,
  InvalidSignInResponseError,
  NoAccountKeysError,
  verifySignInToken,
  WrongPassphraseError,
  WrongRecoveryKeyError,
} from "./connect";
import { encodeRecoveryKey, parseRecoveryKey } from "./recovery-key";
import { RelayError } from "./relay-client";
import {
  createSyncEngine,
  nextSyncDelayMs,
  type SyncCycleProgress,
  type SyncLocalStore,
  type SyncRelayApi,
} from "./sync-engine";

import { anotherDevice, type RealRelay, realRelay } from "@tests/helpers/sync-relay";
import { engineFor, fakeDevice, plain, TEST_KDF, testMasterKey as key } from "./sync-test-kit";

describe("push", () => {
  test("drains the outbox in batches and acknowledges assigned seqs", async () => {
    const relay = await realRelay();
    const device = fakeDevice();
    for (let i = 1; i <= 5; i += 1) device.commitLocal(plain(`e${i}`, 1_000 + i, "device-a", "…"));

    const pushed = await engineFor(device, relay).pushOnce();
    expect(pushed).toBe(5);
    expect(device.outbox).toEqual([]);
    expect(relay.count()).toBe(5);
  });

  test("a relay failure marks the batch failed and surfaces the error", async () => {
    const relay = await realRelay();
    const device = fakeDevice();
    device.commitLocal(plain("e1", 1_001, "device-a", "…"));
    relay.network.inject({ method: "POST", path: "/v1/events" }, { kind: "status", status: 503 }, 1);

    await expect(engineFor(device, relay).pushOnce()).rejects.toThrow("relay 503");
    expect(device.failed.get("e1")).toStartWith("relay 503");
    // The outbox still owns the event; the next pass retries it.
    expect(device.outbox.length).toBe(1);
    await engineFor(device, relay).pushOnce();
    expect(device.outbox.length).toBe(0);
  });

  test("without a master key nothing moves", async () => {
    const device = fakeDevice();
    device.commitLocal(plain("e1", 1_001, "device-a", "…"));
    const engine = createSyncEngine({
      store: device.store,
      relay: await realRelay(),
      masterKey: () => null,
      observe: () => {},
    });
    await expect(engine.pushOnce()).rejects.toThrow(/no master key/);
    expect(device.outbox.length).toBe(1);
  });
});

describe("pull", () => {
  test("pages through the feed, observes clocks BEFORE applying, advances the cursor", async () => {
    const relay = await realRelay();
    const producer = fakeDevice();
    for (let i = 1; i <= 5; i += 1) {
      producer.commitLocal(plain(`e${i}`, 2_000 + i, "device-b", `第${i}条`));
    }
    await engineFor(producer, relay).pushOnce();

    const consumer = fakeDevice();
    const merged = await engineFor(consumer, relay).pullOnce();
    expect(merged).toBe(5);
    expect(consumer.applied.map((e) => e.id)).toEqual(["e1", "e2", "e3", "e4", "e5"]);
    expect(consumer.applied[2].payload).toEqual({
      highlightId: "e3",
      bookId: "b1",
      text: "第3条",
    });
    expect(consumer.observed.length).toBe(5);
    expect(consumer.cursorValue()).toBe(5);

    // Nothing new: the cursor holds still and nothing re-applies.
    expect(await engineFor(consumer, relay).pullOnce()).toBe(0);
    expect(consumer.applied.length).toBe(5);
  });

  test("tells as each page lands, so a pull that fails on a later page has told of the first", async () => {
    const relay = await realRelay();
    const producer = fakeDevice();
    for (let i = 1; i <= 4; i += 1) producer.commitLocal(plain(`e${i}`, 2_000 + i, "device-b", `第${i}条`));
    await engineFor(producer, relay).pushOnce();

    const consumer = fakeDevice();
    let pulls = 0;
    const flaky: SyncRelayApi = {
      ...relay,
      async pullEvents(after, limit) {
        pulls += 1;
        if (pulls === 2) throw new TypeError("Load failed");
        return relay.pullEvents(after, limit);
      },
    };
    let landed = 0;
    const engine = createSyncEngine({
      store: consumer.store,
      relay: flaky,
      masterKey: () => key,
      observe: () => {},
      batchSize: 2,
      onRemoteLanded: () => {
        landed += 1;
      },
    });
    await expect(engine.pullOnce()).rejects.toThrow("Load failed");
    expect(consumer.applied.map((e) => e.id)).toEqual(["e1", "e2"]);
    expect(landed).toBe(1);
  });

  test("a backlog behind the frontier stages later pages and replays once at the end", async () => {
    const relay = await realRelay();
    const producer = fakeDevice();
    // 7 events at batchSize 2 = 4 pages (2+2+2+1).
    for (let i = 1; i <= 7; i += 1) {
      producer.commitLocal(plain(`e${i}`, 2_000 + i, "device-b", `第${i}条`));
    }
    await engineFor(producer, relay).pushOnce();

    // The consumer has its own newer history: every pulled page lands behind
    // its frontier, so applyRemote reports the replay fallback.
    const consumer = fakeDevice();
    consumer.controls.replayOnApply = true;
    const merged = await engineFor(consumer, relay).pullOnce();
    expect(merged).toBe(7);
    // Page 1 applied (and replayed) — then the loop switches to staging.
    expect(consumer.controls.applyCalls).toBe(1);
    expect(consumer.controls.stageCalls).toBe(3);
    // One defensive finalize at the start + ONE finishing replay at the end.
    expect(consumer.controls.finalizeCalls).toBe(2);
    expect(consumer.staged).toEqual([]);
    expect(consumer.applied.map((e) => e.id)).toEqual(["e1", "e2", "e3", "e4", "e5", "e6", "e7"]);
    expect(consumer.cursorValue()).toBe(7);
  });

  test("a replayed FINAL page never enters staging mode", async () => {
    const relay = await realRelay();
    const producer = fakeDevice();
    producer.commitLocal(plain("e1", 2_001, "device-b", "唯一一条"));
    await engineFor(producer, relay).pushOnce();

    const consumer = fakeDevice();
    consumer.controls.replayOnApply = true;
    await engineFor(consumer, relay).pullOnce();
    // A short (< batchSize) page is the last one — nothing follows that could
    // amortize, so it applies directly and only the defensive finalize ran.
    expect(consumer.controls.applyCalls).toBe(1);
    expect(consumer.controls.stageCalls).toBe(0);
    expect(consumer.controls.finalizeCalls).toBe(1);
  });

  test("the wrong key fails loudly instead of merging garbage", async () => {
    const relay = await realRelay();
    const producer = fakeDevice();
    producer.commitLocal(plain("e1", 2_001, "device-b", "秘密"));
    await engineFor(producer, relay).pushOnce();

    const eavesdropper = fakeDevice();
    const wrongKey = deriveMasterKey("错误口令", "c2FsdHNhbHRzYWx0c2FsdA==", TEST_KDF);
    await expect(engineFor(eavesdropper, relay, wrongKey).pullOnce()).rejects.toThrow();
    expect(eavesdropper.applied).toEqual([]);
  });
});

describe("two devices through one relay", () => {
  test("converge on the same applied set regardless of who syncs first", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    const b = fakeDevice();
    a.commitLocal(plain("a1", 1_000, "device-a", "A 的高亮"));
    a.commitLocal(plain("a2", 1_500, "device-a", "A 的第二条"));
    b.commitLocal(plain("b1", 2_000, "device-b", "B 的高亮"));

    const engineA = engineFor(a, relay);
    const engineB = engineFor(b, relay);
    await engineA.syncOnce(); // A: pull(0) → push a1,a2
    await engineB.syncOnce(); // B: pull a1,a2 → push b1
    await engineA.syncOnce(); // A: pull b1

    const ids = (d: ReturnType<typeof fakeDevice>) => d.applied.map((e) => e.id).sort();
    expect(ids(a)).toEqual(["a1", "a2", "b1"]);
    expect(ids(b)).toEqual(["a1", "a2", "b1"]);
    // Neither device ever re-pushed what it pulled (no echo).
    expect(relay.count()).toBe(3);
  });

  test("blobs ride the same relay: push from A, lazy fetch on B", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    const b = fakeDevice();
    const bytes = new TextEncoder().encode("epub 字节内容");
    a.putLocalBlob("bookfile:b1", bytes);

    expect(await engineFor(a, relay).syncBlobsOnce()).toBe(1);
    expect(a.blobStates.get("bookfile:b1")).toBe("synced");

    expect(await engineFor(b, relay).fetchBlob("bookfile:b1")).toBe("fetched");
    expect([...(b.blobs.get("bookfile:b1") ?? [])]).toEqual([...bytes]);
    // The local write enqueued it; fetchBlob must flip it straight to synced.
    expect(b.blobStates.get("bookfile:b1")).toBe("synced");
    expect(b.blobOutbox.size).toBe(0);

    expect(await engineFor(b, relay).fetchBlob("bookfile:missing")).toBe("absent");
  });

  test("a blob over one chunk uploads as sealed parts and downloads back whole", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    const b = fakeDevice();
    // 3 chunks at the test chunk size: 16 + 16 + 9 bytes of plaintext.
    const chunkBytes = 16;
    const plain = new Uint8Array(41).map((_, i) => (i * 7) % 256);
    a.putLocalBlob("bookfile:big", plain);

    const seen: SyncCycleProgress[] = [];
    const engineA = createSyncEngine({
      store: a.store,
      relay,
      masterKey: () => key,
      observe: () => {},
      blobChunkBytes: chunkBytes,
      onProgress: (p) => seen.push({ ...p }),
    });
    expect(await engineA.syncBlobsOnce()).toBe(1);
    expect(a.blobStates.get("bookfile:big")).toBe("synced");
    // Part progress was narrated with the blob's identity attached.
    expect(seen.some((p) => p.blobKey === "bookfile:big" && p.blobPartsTotal === 3)).toBe(true);
    expect(Math.max(...seen.map((p) => p.blobPartsDone))).toBe(3);

    // Device B reassembles through its staged writer — chunk size is NOT
    // negotiated: the descriptor + per-part AAD carry everything needed.
    const engineB = engineFor(b, relay);
    expect(await engineB.fetchBlob("bookfile:big")).toBe("fetched");
    expect([...(b.blobs.get("bookfile:big") ?? [])]).toEqual([...plain]);
    expect(b.blobStates.get("bookfile:big")).toBe("synced");
  });

  test("a corrupted part aborts the staged write and leaves no local blob", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    const b = fakeDevice();
    const plain = new Uint8Array(40).fill(5);
    a.putLocalBlob("bookfile:big", plain);
    const engineA = createSyncEngine({
      store: a.store,
      relay,
      masterKey: () => key,
      observe: () => {},
      blobChunkBytes: 16,
    });
    await engineA.syncBlobsOnce();

    const corrupting: SyncRelayApi = {
      ...relay,
      async getBlobPart(key, index, version) {
        const part = await relay.getBlobPart(key, index, version);
        if (index === 1) part[part.length - 1] ^= 0x01;
        return part;
      },
    };
    await expect(engineFor(b, corrupting).fetchBlob("bookfile:big")).rejects.toThrow();
    expect(b.blobs.has("bookfile:big")).toBe(false);
    expect(b.blobStates.get("bookfile:big")).toBeUndefined();
  });

  test("a download that fails part-way resumes at the first part it lacks", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    const b = fakeDevice();
    const file = new Uint8Array(64).map((_, i) => i);
    a.putLocalBlob("bookfile:big", file);
    await engineFor(a, relay, key, { blobChunkBytes: 16 }).syncBlobsOnce();

    const fetched: number[] = [];
    let dropAt: number | null = 2;
    const flaky: SyncRelayApi = {
      ...relay,
      async getBlobPart(blobKey, index, version) {
        if (index === dropAt) {
          dropAt = null;
          throw new TypeError("network connection was lost");
        }
        fetched.push(index);
        return relay.getBlobPart(blobKey, index, version);
      },
    };
    const engineB = engineFor(b, flaky);
    await expect(engineB.fetchBlob("bookfile:big")).rejects.toThrow("network connection was lost");
    expect(b.blobs.has("bookfile:big")).toBe(false);
    expect(fetched).toEqual([0, 1]);
    // The retry fetches parts 2 and 3 only; 0 and 1 are already on disk.
    expect(await engineB.fetchBlob("bookfile:big")).toBe("fetched");
    expect(fetched).toEqual([0, 1, 2, 3]);
    expect(b.blobs.get("bookfile:big")).toEqual(file);
    expect(b.downloads.size).toBe(0);
  });

  test("a corrupted part is refetched on the next attempt, after the parts already verified", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    const b = fakeDevice();
    const file = new Uint8Array(40).fill(7);
    a.putLocalBlob("bookfile:big", file);
    await engineFor(a, relay, key, { blobChunkBytes: 16 }).syncBlobsOnce();
    let corrupt = true;
    const corrupting: SyncRelayApi = {
      ...relay,
      async getBlobPart(blobKey, index, version) {
        const part = (await relay.getBlobPart(blobKey, index, version)).slice();
        if (index === 1 && corrupt) {
          corrupt = false;
          part[part.length - 1] ^= 0x01;
        }
        return part;
      },
    };
    const engineB = engineFor(b, corrupting);
    await expect(engineB.fetchBlob("bookfile:big")).rejects.toThrow();
    // Only the verified part 0 was staged; nothing is visible as a blob.
    expect(b.downloads.get("bookfile:big")?.parts).toHaveLength(1);
    expect(b.blobs.has("bookfile:big")).toBe(false);
    expect(await engineB.fetchBlob("bookfile:big")).toBe("fetched");
    expect(b.blobs.get("bookfile:big")).toEqual(file);
  });

  test("a download racing a re-upload gets the whole new file, never a mix", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    const b = fakeDevice();
    const before = new Uint8Array(64).fill(1);
    const after = new Uint8Array(64).fill(2);
    a.putLocalBlob("bookfile:big", before);
    const uploader = engineFor(a, relay, key, { blobChunkBytes: 16 });
    await uploader.syncBlobsOnce();

    // Same size, so the same part count and per-part AAD: a mix would open.
    const fetched: Array<[number, string | undefined]> = [];
    let replaced = false;
    const racing: SyncRelayApi = {
      ...relay,
      async getBlobPart(blobKey, index, version) {
        if (index === 2 && !replaced) {
          // Device A replaces the file and commits it between B's parts 1 and 2.
          replaced = true;
          a.putLocalBlob("bookfile:big", after);
          expect(await uploader.syncBlobsOnce()).toBe(1);
        }
        // Recorded once served: the old version's part 2 is gone (404).
        const part = await relay.getBlobPart(blobKey, index, version);
        fetched.push([index, version]);
        return part;
      },
    };
    expect(await engineFor(b, racing).fetchBlob("bookfile:big")).toBe("fetched");
    expect(b.blobs.get("bookfile:big")).toEqual(after);
    // Parts 0 and 1 of the old version, then all four of the new one.
    const versions = [...new Set(fetched.map(([, version]) => version))];
    expect(versions).toHaveLength(2);
    expect(fetched.map(([index]) => index)).toEqual([0, 1, 0, 1, 2, 3]);
    expect(b.downloads.size).toBe(0);
  });

  test("a download cut off under one version never resumes into the next", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    const b = fakeDevice();
    const before = new Uint8Array(64).fill(1);
    const after = new Uint8Array(64).fill(2);
    a.putLocalBlob("bookfile:big", before);
    const uploader = engineFor(a, relay, key, { blobChunkBytes: 16 });
    await uploader.syncBlobsOnce();
    let drop = true;
    const fetched: number[] = [];
    const flaky: SyncRelayApi = {
      ...relay,
      async getBlobPart(blobKey, index, version) {
        if (index === 2 && drop) {
          drop = false;
          throw new TypeError("network connection was lost");
        }
        fetched.push(index);
        return relay.getBlobPart(blobKey, index, version);
      },
    };
    const engineB = engineFor(b, flaky);
    await expect(engineB.fetchBlob("bookfile:big")).rejects.toThrow("network connection was lost");
    // Parts 0 and 1 of the old version wait on B's disk; then the file changes.
    a.putLocalBlob("bookfile:big", after);
    await uploader.syncBlobsOnce();
    expect(await engineB.fetchBlob("bookfile:big")).toBe("fetched");
    expect(b.blobs.get("bookfile:big")).toEqual(after);
    expect(fetched).toEqual([0, 1, 0, 1, 2, 3]);
  });

  test("a part lost under the version still committed fails the download instead of looping", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    a.putLocalBlob("bookfile:big", new Uint8Array(40).fill(3));
    await engineFor(a, relay, key, { blobChunkBytes: 16 }).syncBlobsOnce();
    const [lost] = [...relay.shelf.keys()].filter((name) => name.endsWith("#1"));
    relay.shelf.delete(lost);
    const b = fakeDevice();
    await expect(engineFor(b, relay).fetchBlob("bookfile:big")).rejects.toMatchObject({ status: 404 });
    expect(b.blobs.has("bookfile:big")).toBe(false);
  });

  test("an upload reads the file one part at a time", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    a.putLocalBlob("bookfile:big", new Uint8Array(41).fill(3));
    expect(await engineFor(a, relay, key, { blobChunkBytes: 16 }).syncBlobsOnce()).toBe(1);
    expect(a.controls.rangeReads).toEqual([
      { key: "bookfile:big", offset: 0, length: 16 },
      { key: "bookfile:big", offset: 16, length: 16 },
      { key: "bookfile:big", offset: 32, length: 9 },
    ]);
  });

  /** A relay whose part upload fails once at `dropAt`; `sent` records the parts that landed. */
  function droppingPart(relay: SyncRelayApi, dropAt: number) {
    const sent: number[] = [];
    let drop: number | null = dropAt;
    const flaky: SyncRelayApi = {
      ...relay,
      async putBlobPart(blobKey, index, parts, bytes, upload) {
        if (index === drop) {
          drop = null;
          throw new TypeError("network connection was lost");
        }
        sent.push(index);
        await relay.putBlobPart(blobKey, index, parts, bytes, upload);
      },
    };
    return { flaky, sent };
  }

  test("an upload cut off part-way resumes at the first part the relay lacks", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    const file = new Uint8Array(64).map((_, i) => i);
    a.putLocalBlob("bookfile:big", file);
    const { flaky, sent } = droppingPart(relay, 2);
    const seen: SyncCycleProgress[] = [];
    const engine = createSyncEngine({
      store: a.store,
      relay: flaky,
      masterKey: () => key,
      observe: () => {},
      blobChunkBytes: 16,
      onProgress: (p) => seen.push({ ...p }),
    });
    expect(await engine.syncBlobsOnce()).toBe(0);
    expect(a.blobStates.get("bookfile:big")).toContain("failed");
    expect(sent).toEqual([0, 1]);

    seen.length = 0;
    expect(await engine.syncBlobsOnce()).toBe(1);
    // Parts 0 and 1 are neither sent nor read again.
    expect(sent).toEqual([0, 1, 2, 3]);
    expect(a.controls.rangeReads.map((r) => r.offset)).toEqual([0, 16, 32, 32, 48]);
    // The parts already on the relay count as done from the start.
    expect(seen.find((p) => p.blobPartsTotal === 4)?.blobPartsDone).toBe(2);
    expect(a.blobStates.get("bookfile:big")).toBe("synced");

    const b = fakeDevice();
    expect(await engineFor(b, relay).fetchBlob("bookfile:big")).toBe("fetched");
    expect(b.blobs.get("bookfile:big")).toEqual(file);
  });

  test("parts that all landed before a lost commit are not sent again", async () => {
    const relay = await realRelay();
    let lose = true;
    const losing: SyncRelayApi = {
      ...relay,
      async commitBlob(blobKey, parts, upload) {
        if (lose) {
          lose = false;
          throw new TypeError("network connection was lost");
        }
        return relay.commitBlob(blobKey, parts, upload);
      },
    };
    const { flaky, sent } = droppingPart(losing, -1);
    const a = fakeDevice();
    a.putLocalBlob("bookfile:big", new Uint8Array(40).fill(4));
    const engine = engineFor(a, flaky, key, { blobChunkBytes: 16 });
    expect(await engine.syncBlobsOnce()).toBe(0);
    expect(await engine.syncBlobsOnce()).toBe(1);
    expect(sent).toEqual([0, 1, 2]);
    expect(relay.shelf.has("bookfile:big")).toBe(true);
  });

  test("content replaced under the same key between attempts uploads again from part 0", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    a.putLocalBlob("bookfile:big", new Uint8Array(64).fill(1));
    const { flaky, sent } = droppingPart(relay, 2);
    const engine = engineFor(a, flaky, key, { blobChunkBytes: 16 });
    expect(await engine.syncBlobsOnce()).toBe(0);
    // Same size, so the same part count and the same per-part AAD: only the
    // upload id tells the staged parts 0 and 1 apart from the new content's.
    const replaced = new Uint8Array(64).fill(2);
    a.putLocalBlob("bookfile:big", replaced);
    expect(await engine.syncBlobsOnce()).toBe(1);
    expect(sent).toEqual([0, 1, 0, 1, 2, 3]);

    const b = fakeDevice();
    expect(await engineFor(b, relay).fetchBlob("bookfile:big")).toBe("fetched");
    expect(b.blobs.get("bookfile:big")).toEqual(replaced);
  });

  test("a relay that cannot report staged parts gets the whole upload again", async () => {
    const withoutStatus = async () => {
      const { stagedBlobParts: _staged, ...old } = await realRelay();
      return old;
    };
    // An older relay answers the status query as a plain HEAD: no count.
    const answeringPlainHead = async () => {
      const relay = await realRelay();
      relay.network.inject(
        (route) => route.method === "HEAD" && route.url.searchParams.has("upload"),
        { kind: "status", status: 200 },
        Number.POSITIVE_INFINITY,
      );
      return relay;
    };
    for (const relay of [await withoutStatus(), await answeringPlainHead()]) {
      const a = fakeDevice();
      const file = new Uint8Array(64).map((_, i) => 255 - i);
      a.putLocalBlob("bookfile:big", file);
      const { flaky, sent } = droppingPart(relay, 2);
      const engine = engineFor(a, flaky, key, { blobChunkBytes: 16 });
      expect(await engine.syncBlobsOnce()).toBe(0);
      expect(await engine.syncBlobsOnce()).toBe(1);
      expect(sent).toEqual([0, 1, 0, 1, 2, 3]);
      const b = fakeDevice();
      expect(await engineFor(b, relay).fetchBlob("bookfile:big")).toBe("fetched");
      expect(b.blobs.get("bookfile:big")).toEqual(file);
    }
  });

  test("a file replaced while its parts upload is not committed; its new content goes next", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    a.putLocalBlob("bookfile:big", new Uint8Array(40).fill(1));
    let swapped = false;
    const swapping: SyncRelayApi = {
      ...relay,
      async putBlobPart(blobKey, index, parts, bytes, upload) {
        await relay.putBlobPart(blobKey, index, parts, bytes, upload);
        if (index === 1 && !swapped) {
          swapped = true;
          a.putLocalBlob("bookfile:big", new Uint8Array(40).fill(2));
        }
      },
    };
    const engine = engineFor(a, swapping, key, { blobChunkBytes: 16 });
    expect(await engine.syncBlobsOnce()).toBe(0);
    expect(relay.shelf.has("bookfile:big")).toBe(false);
    // What came of the old content's upload is not recorded for the new one.
    expect(a.blobStates.get("bookfile:big")).toBeUndefined();
    expect(await engine.syncBlobsOnce()).toBe(1);

    const b = fakeDevice();
    expect(await engineFor(b, relay).fetchBlob("bookfile:big")).toBe("fetched");
    expect(b.blobs.get("bookfile:big")).toEqual(new Uint8Array(40).fill(2));
  });

  test("a file replaced and put back while a part is read sends nothing of what stood in between", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    const chosen = new Uint8Array(40).fill(1);
    a.putLocalBlob("cover:b1", chosen);
    let swapped = false;
    const swapping: SyncLocalStore = {
      ...a.store,
      async readBlobRange(...asked) {
        if (swapped) return a.store.readBlobRange(...asked);
        swapped = true;
        a.putLocalBlob("cover:b1", new Uint8Array(40).fill(2));
        const bytes = await a.store.readBlobRange(...asked);
        a.putLocalBlob("cover:b1", chosen);
        return bytes;
      },
    };
    const engine = engineFor({ ...a, store: swapping }, relay, key, { blobChunkBytes: 16 });
    // The digest is the same before and after the read; only the read can tell.
    expect(await engine.syncBlobsOnce()).toBe(0);
    expect(await engine.syncBlobsOnce()).toBe(1);

    const b = fakeDevice();
    expect(await engineFor(b, relay).fetchBlob("cover:b1")).toBe("fetched");
    expect(b.blobs.get("cover:b1")).toEqual(chosen);
  });

  test("a quota refusal is retried once the account has room, covers first", async () => {
    // A free plan with room for 100 sealed bytes.
    const relay = await realRelay({ config: { maxAccountBlobBytes: 100 } });
    const a = fakeDevice();
    a.putLocalBlob("bookfile:b1", new Uint8Array(40)); // seals to 81
    a.putLocalBlob("cover:b1", new Uint8Array(10)); // seals to 51
    const engine = engineFor(a, relay);
    // Only the first fits; the rest are refused for room and leave the outbox.
    expect(await engine.syncOnce()).toMatchObject({ blobs: 1, uploadErrorCode: "sync/quota" });
    expect(a.blobStates.get("bookfile:b1")).toBe("synced");
    expect(a.blobStates.get("cover:b1")).toBe("rejected: sync/quota");
    // No room yet: the refusal stands, nothing is re-uploaded into a 413.
    expect(await engine.syncOnce()).toMatchObject({ blobs: 0, uploadErrorCode: "sync/quota" });
    expect(a.blobStates.get("cover:b1")).toBe("rejected: sync/quota");
    // The account grows (a tier bought): the cover goes back in and lands.
    await relay.setTier("sync");
    const restored = await engine.syncOnce();
    expect(restored.blobs).toBe(1);
    expect(restored.uploadErrorCode).toBeUndefined();
    expect(a.blobStates.get("cover:b1")).toBe("synced");
    expect(relay.shelf.has("cover:b1")).toBe(true);
  });

  test("a refused part holds the import until commit, while another book reaches the peer", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    const b = fakeDevice();
    let full = true;
    const source = new Uint8Array([1, 2, 3, 4, 5]);
    const metered: SyncRelayApi = {
      ...relay,
      async putBlobPart(key, index, parts, bytes, upload) {
        if (full && index === 1) throw new RelayError(413, "full", "relay/blob-quota-exceeded");
        await relay.putBlobPart(key, index, parts, bytes, upload);
      },
      async blobQuota() {
        return { usedBytes: 0, maxBytes: full ? 1 : 1024 };
      },
    };
    // Mirror the native outbox's file prerequisite. Its filtering, counts and
    // lifecycle are independently exercised against SQLite in the store tests.
    a.store.outboxEvents = async (limit) =>
      a.outbox.filter((event) => a.blobStates.get(`bookfile:${event.id}`) === "synced").slice(0, limit);
    for (const [index, id] of ["large", "small"].entries()) {
      const sourceBlobKey = `bookfile:${id}`;
      a.putLocalBlob(sourceBlobKey, index ? source.slice(0, 1) : source);
      a.commitLocal({
        ...plain(id, 1000 + index, "a", ""),
        type: "book.imported",
        payload: { bookId: id, sourceBlobKey },
      });
    }
    const sender = engineFor(a, metered, key, { blobChunkBytes: 3, checkpointPublish: { minEvents: 1, retryMs: 0 } });
    const receiver = engineFor(b, relay, key, { blobChunkBytes: 3 });
    expect(await sender.syncOnce()).toMatchObject({ pushed: 1, blobs: 1, uploadErrorCode: "sync/quota" });
    expect(await sender.syncOnce()).toMatchObject({ pushed: 0, uploadErrorCode: "sync/quota" });
    expect(await relay.latestSnapshot(1)).toBeNull();
    expect(await receiver.pullOnce()).toBe(1);
    expect(b.applied.map((e) => e.id)).toEqual(["small"]);
    full = false;
    const recovered = await sender.syncOnce();
    expect(recovered.pushed).toBe(1);
    expect(recovered.uploadErrorCode).toBeUndefined();
    expect(await receiver.pullOnce()).toBe(1);
    expect(await receiver.fetchBlob("bookfile:large")).toBe("fetched");
    expect(b.blobs.get("bookfile:large")).toEqual(source);
  });

  test("re-queueing is greedy against the headroom, covers before book files", async () => {
    const relay = await realRelay();
    const quota: SyncRelayApi = {
      ...relay,
      async blobQuota() {
        return { usedBytes: 0, maxBytes: 120 };
      },
    };
    const a = fakeDevice();
    a.putLocalBlob("bookfile:b1", new Uint8Array(40)); // seals to 81
    a.putLocalBlob("cover:b1", new Uint8Array(10)); // seals to 51
    a.putLocalBlob("bookfile:b2", new Uint8Array(20)); // seals to 61
    await a.store.markBlobsRejected(await a.store.outboxBlobs(10), "sync/quota");
    // 120 bytes of room: the cover (51) and then b2 (61) fit; b1 (81) does not.
    expect(await engineFor(a, quota).syncBlobsOnce()).toBe(2);
    expect(a.blobStates.get("cover:b1")).toBe("synced");
    expect(a.blobStates.get("bookfile:b2")).toBe("synced");
    expect(a.blobStates.get("bookfile:b1")).toBe("rejected: sync/quota");
  });

  test("only a refusal of the blob itself is terminal; 408 and 5xx stay queued, and none dams the queue", async () => {
    const relay = await realRelay();
    const refusing: SyncRelayApi = {
      ...relay,
      async putBlob(key, bytes) {
        if (key === "bookfile:huge") throw new RelayError(413, "blob exceeds the size cap");
        if (key === "bookfile:malformed") throw new RelayError(400, "malformed blob key");
        if (key === "bookfile:flaky") throw new RelayError(503, "relay hiccup");
        if (key === "bookfile:slow") throw new RelayError(408, "request timeout");
        return relay.putBlob(key, bytes);
      },
    };
    const a = fakeDevice();
    for (const name of ["huge", "malformed", "flaky", "slow", "ok"])
      a.putLocalBlob(`bookfile:${name}`, new Uint8Array(10));

    const outcome = await engineFor(a, refusing).syncOnce();
    expect(outcome).toMatchObject({ blobs: 1, uploadErrorCode: "sync/file-too-large" });
    // The relay's final word about this file: out of the outbox, never re-uploaded.
    for (const name of ["huge", "malformed"]) {
      expect(a.blobStates.get(`bookfile:${name}`)).toContain("rejected");
      expect(a.blobOutbox.has(`bookfile:${name}`)).toBe(false);
    }
    // Transient: stays queued for the next cycle.
    for (const name of ["flaky", "slow"]) {
      expect(a.blobStates.get(`bookfile:${name}`)).toContain("failed");
      expect(a.blobOutbox.has(`bookfile:${name}`)).toBe(true);
    }
    expect(a.blobStates.get("bookfile:ok")).toBe("synced");
  });

  test("a rate-limited blob upload stays queued and the cycle fails with the relay's Retry-After", async () => {
    const relay = await realRelay();
    let limited = true;
    const throttled: SyncRelayApi = {
      ...relay,
      async putBlob(key, bytes) {
        if (limited) throw new RelayError(429, "too many requests for this account; slow down", undefined, 60_000);
        return relay.putBlob(key, bytes);
      },
    };
    const a = fakeDevice();
    a.putLocalBlob("bookfile:b1", new Uint8Array(10));
    a.putLocalBlob("bookfile:b2", new Uint8Array(10));
    const engine = engineFor(a, throttled);

    // The scheduler paces the next cycle from the error the cycle fails with.
    const refused = await engine.syncOnce().catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(RelayError);
    expect(refused).toMatchObject({ status: 429, retryAfterMs: 60_000 });
    // The account is throttled, not the file: nothing is rejected, and the
    // pass stops instead of spending the window on refusals.
    expect(a.blobStates.get("bookfile:b1")).toContain("failed");
    expect(a.blobStates.get("bookfile:b2")).toBeUndefined();
    expect([...a.blobOutbox]).toEqual(["bookfile:b1", "bookfile:b2"]);

    limited = false;
    expect(await engine.syncOnce()).toMatchObject({ blobs: 2 });
    expect(a.blobStates.get("bookfile:b1")).toBe("synced");
  });

  test("an expired session during a blob upload keeps the blob queued and surfaces the 401", async () => {
    const relay = await realRelay();
    const signedOut: SyncRelayApi = {
      ...relay,
      async putBlobPart() {
        throw new RelayError(401, "authentication required");
      },
    };
    const a = fakeDevice();
    a.putLocalBlob("bookfile:big", new Uint8Array(40));
    const engine = engineFor(a, signedOut, key, { blobChunkBytes: 16 });
    // The scheduler turns a 401 into the unauthenticated state; the outbox
    // keeps the file for after the re-login.
    await expect(engine.syncOnce()).rejects.toMatchObject({ status: 401 });
    expect(a.blobOutbox.has("bookfile:big")).toBe(true);
    expect(a.blobStates.get("bookfile:big")).not.toContain("rejected");
  });

  test("a commit that finds staged parts gone uploads the file again instead of rejecting it", async () => {
    const relay = await realRelay();
    let swept = true;
    const sweeping: SyncRelayApi = {
      ...relay,
      async commitBlob(key, parts, upload) {
        if (swept) {
          swept = false;
          throw new RelayError(400, "missing staged part 1", "relay/blob-parts-missing");
        }
        return relay.commitBlob(key, parts, upload);
      },
    };
    const a = fakeDevice();
    a.putLocalBlob("bookfile:big", new Uint8Array(40));
    const engine = engineFor(a, sweeping, key, { blobChunkBytes: 16 });
    expect(await engine.syncBlobsOnce()).toBe(0);
    expect(a.blobStates.get("bookfile:big")).toContain("failed");
    expect(await engine.syncBlobsOnce()).toBe(1);
    expect(a.blobStates.get("bookfile:big")).toBe("synced");
  });

  test("a relay's stable 413 code decides quota versus size, whatever the wording", async () => {
    const relay = await realRelay();
    const refusing: SyncRelayApi = {
      ...relay,
      async putBlob(key) {
        if (key === "bookfile:full") {
          throw new RelayError(413, "no room", "relay/blob-quota-exceeded");
        }
        throw new RelayError(413, "over the account quota?", "relay/blob-part-too-large");
      },
    };
    const a = fakeDevice();
    a.putLocalBlob("bookfile:full", new Uint8Array(10));
    a.putLocalBlob("bookfile:big", new Uint8Array(10));
    expect(await engineFor(a, refusing).syncOnce()).toMatchObject({ blobs: 0, uploadErrorCode: "sync/quota" });
    expect(a.blobStates.get("bookfile:full")).toBe("rejected: sync/quota");
    expect(a.blobStates.get("bookfile:big")).toBe("rejected: sync/file-too-large");
  });

  test("a cycle says when files are still queued behind its bounded file pass", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    for (const name of ["b1", "b2", "b3", "b4", "b5"]) a.putLocalBlob(`bookfile:${name}`, new Uint8Array(10));
    const engine = engineFor(a, relay, key, { blobBatchSize: 2 });
    // The scheduler follows a full pass at once instead of after a poll: a
    // new book's events wait for its file.
    expect(await engine.syncOnce()).toMatchObject({ blobs: 2, moreBlobs: true });
    expect(await engine.syncOnce()).toMatchObject({ blobs: 2, moreBlobs: true });
    expect(await engine.syncOnce()).toMatchObject({ blobs: 1, moreBlobs: false });
    expect(a.blobOutbox.size).toBe(0);
  });

  test("files refused for their size do not hold up the ones behind them; a full account does", async () => {
    const relay = await realRelay();
    let answer: "relay/blob-part-too-large" | "relay/blob-quota-exceeded" = "relay/blob-part-too-large";
    const refusing: SyncRelayApi = {
      ...relay,
      async putBlob() {
        throw new RelayError(413, "refused", answer);
      },
    };
    const a = fakeDevice();
    for (const name of ["b1", "b2", "b3", "b4", "b5"]) a.putLocalBlob(`bookfile:${name}`, new Uint8Array(10));
    const engine = engineFor(a, refusing, key, { blobBatchSize: 2 });
    expect(await engine.syncOnce()).toMatchObject({ blobs: 0, blobsFailed: 0, moreBlobs: true });
    answer = "relay/blob-quota-exceeded";
    expect(await engine.syncOnce()).toMatchObject({ blobs: 0, blobsFailed: 0, moreBlobs: false });
  });

  test("a cycle counts the files that went back in the queue", async () => {
    const relay = await realRelay();
    relay.network.inject((route) => route.path.startsWith("/v1/blobs"), { kind: "status", status: 503 }, 1);
    const a = fakeDevice();
    for (const name of ["b1", "b2"]) a.putLocalBlob(`bookfile:${name}`, new Uint8Array(10));
    expect(await engineFor(a, relay).syncOnce()).toMatchObject({ blobs: 1, blobsFailed: 1, moreBlobs: false });
  });

  test("a full file pass that landed nothing does not ask to be followed at once", async () => {
    const relay = await realRelay();
    relay.network.inject((route) => route.path.startsWith("/v1/blobs"), { kind: "status", status: 503 }, 10);
    const a = fakeDevice();
    for (const name of ["b1", "b2", "b3"]) a.putLocalBlob(`bookfile:${name}`, new Uint8Array(10));
    const outcome = await engineFor(a, relay, key, { blobBatchSize: 2 }).syncOnce();
    expect(outcome).toMatchObject({ blobs: 0, moreBlobs: false });
    expect(a.blobOutbox.size).toBe(3);
  });
});

// Orders of steps specs/sync/device-blobs.qnt found, each replayed once;
// sync-interleaving.test.ts looks for more.
describe("a file that changes while the relay is asked about it", () => {
  const OLD = new Uint8Array(12).fill(1);
  const NEW = new Uint8Array(12).fill(2);

  /** `relay`, with `meanwhile` happening once before `call`'s answer arrives. */
  function during(relay: RealRelay, call: "putBlob" | "headBlob" | "getBlobVersioned", meanwhile: () => unknown) {
    let happened = false;
    const original = relay[call] as (...args: unknown[]) => Promise<unknown>;
    const asked = async (...args: unknown[]) => {
      const settled = await original(...args).then(
        (value) => () => value,
        (error: unknown) => () => {
          throw error;
        },
      );
      if (!happened) {
        happened = true;
        await meanwhile();
      }
      return settled();
    };
    return { ...relay, [call]: asked } as SyncRelayApi;
  }

  test("a cover chosen while the previous one is stored still goes to the relay", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    a.putLocalBlob("cover:b1", OLD);
    const engine = engineFor(
      a,
      during(relay, "putBlob", () => a.putLocalBlob("cover:b1", NEW)),
    );
    await engine.syncOnce();
    expect(a.blobOutbox.has("cover:b1")).toBe(true);
    await engine.syncOnce();

    const b = fakeDevice();
    expect(await engineFor(b, relay).fetchBlob("cover:b1")).toBe("fetched");
    expect(b.blobs.get("cover:b1")).toEqual(NEW);
  });

  test("a cover chosen while the previous one is refused is not refused with it", async () => {
    const relay = await realRelay({ config: { maxAccountBlobBytes: 100 } });
    const a = fakeDevice();
    a.putLocalBlob("cover:b1", new Uint8Array(200));
    const engine = engineFor(
      a,
      during(relay, "putBlob", () => a.putLocalBlob("cover:b1", NEW)),
    );
    await engine.syncOnce();
    expect(a.blobStates.get("cover:b1")).toBeUndefined();
    await engine.syncOnce();
    expect(a.blobStates.get("cover:b1")).toBe("synced");
  });

  test("a cover chosen while the relay is asked about the previous one is sent", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    a.putLocalBlob("cover:b1", OLD);
    await engineFor(a, relay).syncOnce();
    a.adoptOtherAccount();
    const engine = engineFor(
      a,
      during(relay, "headBlob", () => a.putLocalBlob("cover:b1", NEW)),
    );
    await engine.syncOnce();
    const b = fakeDevice();
    await engineFor(b, relay).fetchBlob("cover:b1");
    expect(b.blobs.get("cover:b1")).toEqual(NEW);
  });

  test("a cover chosen while an older one downloads stays, and goes to the relay", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    a.putLocalBlob("cover:b1", OLD);
    await engineFor(a, relay).syncOnce();

    const b = fakeDevice();
    const engine = engineFor(
      b,
      during(relay, "getBlobVersioned", () => b.putLocalBlob("cover:b1", NEW)),
    );
    expect(await engine.fetchBlob("cover:b1")).toBe("fetched");
    expect(b.blobs.get("cover:b1")).toEqual(NEW);
    expect(b.blobOutbox.has("cover:b1")).toBe(true);
  });

  test("a book removed while its file downloads, or just before, does not get it back", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    a.putLocalBlob("bookfile:b1", OLD);
    await engineFor(a, relay).syncOnce();

    const b = fakeDevice();
    b.reference("bookfile:b1");
    const engine = engineFor(
      b,
      during(relay, "getBlobVersioned", () => b.releaseBlob("bookfile:b1")),
    );
    expect(await engine.fetchBlob("bookfile:b1")).toBe("absent");
    expect(await engine.fetchBlob("bookfile:b1")).toBe("absent");
    expect(b.blobs.has("bookfile:b1")).toBe(false);
    // The relay's copy is still this device's to delete.
    await engine.syncOnce();
    expect(relay.shelf.has("bookfile:b1")).toBe(false);
  });

  test("a file whose deletion is read while it downloads is offered to the relay again", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    a.putLocalBlob("bookfile:b1", OLD);
    await engineFor(a, relay).syncOnce();

    const b = fakeDevice();
    b.reference("bookfile:b1");
    const engine = engineFor(
      b,
      during(relay, "getBlobVersioned", async () => {
        await relay.deleteBlob("bookfile:b1");
        await engineFor(b, relay).syncOnce();
      }),
    );
    expect(await engine.fetchBlob("bookfile:b1")).toBe("fetched");
    await engineFor(b, relay).syncOnce();
    expect(b.blobStates.get("bookfile:b1")).toBe("synced");
    expect(relay.shelf.has("bookfile:b1")).toBe(true);
  });
});

describe("connect flow", () => {
  const material = new Map<string, { kdfSalt: string; kdfParams: typeof TEST_KDF; keyCheck: string }>();
  // Each test starts from an empty relay account store, independent of test order.
  beforeEach(() => material.clear());
  function fakeAuthRelay(accountId: string) {
    // Session enforcement mirrors production: publishKeys is an authed call,
    // and the session only exists AFTER verify — a connect flow that hands
    // phase 2 a client not serving the fresh session must fail here too.
    let servedSession: string | null = null;
    return {
      /** What useSyncConnection wires into the phase-2 relay client. */
      serveSession: (session: string | null) => {
        servedSession = session;
      },
      async verifyMagicLink(_token: string) {
        return {
          session: "sess",
          accountId,
          email: `${accountId}@example.com`,
          keys: material.get(accountId) ?? null,
        };
      },
      async publishKeys(keys: { kdfSalt: string; kdfParams: typeof TEST_KDF; keyCheck: string }) {
        if (servedSession !== "sess") throw new Error("relay 401: authentication required");
        if (material.has(accountId)) {
          return { outcome: "conflict" as const, keys: material.get(accountId) ?? null };
        }
        material.set(accountId, keys);
        return { outcome: "set" as const };
      },
    };
  }
  const derive = (p: string, s: string) => deriveMasterKey(p, s, TEST_KDF);
  const passphrase = (value: string) => ({ kind: "passphrase" as const, passphrase: value });

  test("phase 1 reports the account email — the identity the UI must show", async () => {
    const relay = fakeAuthRelay("acc-1");
    const verification = await verifySignInToken(relay, "t1");
    expect(verification.email).toBe("acc-1@example.com");
    expect(verification.keys).toBeNull();
  });

  test("phase 1 fails closed when the relay omits or cannot visibly identify the account", async () => {
    for (const email of [undefined, "not-an-email", "\u200b@\u200b.\u200b", "\u034f@\u034f.\u034f"]) {
      const malformedRelay = {
        async verifyMagicLink() {
          return {
            session: "sess",
            accountId: "acc-legacy",
            email: email as string,
            keys: null,
          };
        },
      };
      await expect(verifySignInToken(malformedRelay, "t1")).rejects.toThrow(InvalidSignInResponseError);
    }
  });

  test("phase 1 treats invalid 2xx JSON as a consumed, malformed response", async () => {
    const malformedRelay = {
      async verifyMagicLink(): Promise<never> {
        throw new SyntaxError("Unexpected end of JSON input");
      },
    };
    await expect(verifySignInToken(malformedRelay, "t1")).rejects.toThrow(InvalidSignInResponseError);
  });

  test("first device mints; second device with the right passphrase joins; wrong one is refused", async () => {
    material.clear();
    const relay = fakeAuthRelay("acc-1");
    const firstVerification = await verifySignInToken(relay, "t1");
    relay.serveSession(firstVerification.session);
    const first = await establishEncryption(relay, firstVerification, passphrase("鲸鱼在唱歌"), { derive });
    expect(first.createdKeys).toBe(true);

    const secondVerification = await verifySignInToken(relay, "t2");
    relay.serveSession(secondVerification.session);
    const second = await establishEncryption(relay, secondVerification, passphrase("鲸鱼在唱歌"), { derive });
    expect(second).toEqual({ masterKeyBase64: first.masterKeyBase64, createdKeys: false });

    const thirdVerification = await verifySignInToken(relay, "t3");
    relay.serveSession(thirdVerification.session);
    await expect(establishEncryption(relay, thirdVerification, passphrase("打错了"), { derive })).rejects.toThrow(
      WrongPassphraseError,
    );
  });

  test("a device that forgot the passphrase joins with the account's recovery key", async () => {
    material.clear();
    const relay = fakeAuthRelay("acc-4");
    const firstVerification = await verifySignInToken(relay, "t1");
    relay.serveSession(firstVerification.session);
    const first = await establishEncryption(relay, firstVerification, passphrase("鲸鱼在唱歌"), { derive });
    const written = encodeRecoveryKey(fromBase64(first.masterKeyBase64));

    const laterVerification = await verifySignInToken(relay, "t2");
    relay.serveSession(laterVerification.session);
    // Typed by hand: lower case, spaces for dashes.
    const typed = parseRecoveryKey(written.toLowerCase().replaceAll("-", " "));
    const later = await establishEncryption(
      relay,
      laterVerification,
      { kind: "recoveryKey", masterKey: typed },
      {
        derive,
      },
    );
    expect(later).toEqual({ masterKeyBase64: first.masterKeyBase64, createdKeys: false });

    // Another account's key is well formed, and still refused.
    const foreign = { kind: "recoveryKey" as const, masterKey: new Uint8Array(32).fill(9) };
    await expect(establishEncryption(relay, laterVerification, foreign, { derive })).rejects.toThrow(
      WrongRecoveryKeyError,
    );
  });

  test("a recovery key cannot start an account no device has set a passphrase for", async () => {
    material.clear();
    const relay = fakeAuthRelay("acc-5");
    const verification = await verifySignInToken(relay, "t1");
    relay.serveSession(verification.session);
    const key = { kind: "recoveryKey" as const, masterKey: new Uint8Array(32).fill(3) };
    await expect(establishEncryption(relay, verification, key, { derive })).rejects.toThrow(NoAccountKeysError);
    expect(material.has("acc-5")).toBe(false);
  });

  test("the first device's key publish already carries the fresh session", async () => {
    material.clear();
    const relay = fakeAuthRelay("acc-3");
    const verification = await verifySignInToken(relay, "t");
    // No serveSession — the exact regression that burned a live sign-in
    // token on first deploy: publishing before the session is served 401s.
    await expect(establishEncryption(relay, verification, passphrase("鲸鱼在唱歌"), { derive })).rejects.toThrow(/401/);
  });

  test("losing the publish race falls back to verifying the winner's material", async () => {
    material.clear();
    // The "winner" publishes between our verify and publish: simulate by
    // pre-seeding material with the SAME passphrase but a different salt.
    const winnerSalt = "d2lubmVyc2FsdHNhbHQ=";
    const winnerKey = deriveMasterKey("共享口令", winnerSalt, TEST_KDF);
    const { makeKeyCheck } = await import("../sync-envelope");
    const race = {
      async verifyMagicLink() {
        return { session: "sess", accountId: "acc-2", email: "acc-2@example.com", keys: null }; // looked empty…
      },
      async publishKeys() {
        // …but someone else landed first.
        return {
          outcome: "conflict" as const,
          keys: { kdfSalt: winnerSalt, kdfParams: TEST_KDF, keyCheck: makeKeyCheck(winnerKey) },
        };
      },
    };
    const verification = await verifySignInToken(race, "t");
    const result = await establishEncryption(race, verification, passphrase("共享口令"), { derive });
    // The loser ends with the WINNER's key (their salt), not its own minting —
    // and it was not this device that created it.
    expect(result).toEqual({ masterKeyBase64: Buffer.from(winnerKey).toString("base64"), createdKeys: false });
  });
});

describe("retry pacing", () => {
  test("exponential from base, capped", () => {
    expect(nextSyncDelayMs(0)).toBe(5 * 60_000);
    expect(nextSyncDelayMs(1)).toBe(10 * 60_000);
    expect(nextSyncDelayMs(2)).toBe(20 * 60_000);
    expect(nextSyncDelayMs(3)).toBe(30 * 60_000);
    expect(nextSyncDelayMs(10)).toBe(30 * 60_000);
    expect(nextSyncDelayMs(1, { baseMs: 1_000, maxMs: 3_000 })).toBe(2_000);
  });
});

describe("verification (the `unverified` bookkeeping) — never re-upload to find out", () => {
  test("a pull settles push bookkeeping from the seqs it carries", async () => {
    const relay = await realRelay();
    const device = fakeDevice();
    const event = plain("e1", 2_001, "device-a", "一条");
    device.commitLocal(event);
    await engineFor(device, relay).pushOnce();
    expect(device.outbox).toEqual([]);
    // The ack was lost: the row is back in the outbox. The next pull hands
    // the event back WITH its seq — settled, nothing to push.
    device.outbox.push(event);
    await engineFor(device, relay).pullOnce();
    expect(device.outbox).toEqual([]);
    expect(device.remoteIds.get("e1")).toBe(1);
    expect(relay.count()).toBe(1);
  });

  test("an account adoption verifies by id and HEAD; only what is truly absent is pushed", async () => {
    const relay = await realRelay();
    const device = fakeDevice();
    for (let i = 1; i <= 5; i += 1) device.commitLocal(plain(`e${i}`, 2_000 + i, "device-a", `第${i}条`));
    device.putLocalBlob("bookfile:b1", new Uint8Array(100));
    device.putLocalBlob("bookfile:b2", new Uint8Array(3_000)); // > chunk: v2
    const engine = engineFor(device, relay, undefined, { blobChunkBytes: 1_000 });
    await engine.pushOnce();
    await engine.syncBlobsOnce();
    expect(relay.count()).toBe(5);
    // Something the relay never got, and a blob whose remote copy is torn.
    device.commitLocal(plain("e6", 2_006, "device-a", "第6条"));
    device.putLocalBlob("bookfile:b3", new Uint8Array(10));
    relay.shelf.corrupt("bookfile:b1", new Uint8Array(7));

    device.adoptOtherAccount();
    expect(device.unverified.size).toBe(6);
    expect(device.unverifiedBlobs.size).toBe(3);

    const before = relay.network.log.length;
    const settled = await engine.verifyOnce();
    expect(settled).toBe(9);
    const asked = relay.network.log.slice(before);
    expect(asked.filter((x) => x.method === "POST" && x.path === "/v1/events/have")).toHaveLength(1);
    expect(asked.filter((x) => x.method === "HEAD")).toHaveLength(3);
    expect(device.unverified.size).toBe(0);
    expect(device.unverifiedBlobs.size).toBe(0);
    // Exactly e6 owes a push; b1 (size mismatch) and b3 (absent) owe an
    // upload; b2's staged parts add up and stay synced.
    expect(device.outbox.map((e) => e.id)).toEqual(["e6"]);
    expect([...device.blobOutbox].sort()).toEqual(["bookfile:b1", "bookfile:b3"]);
    expect(device.blobStates.get("bookfile:b2")).toBe("synced");
    for (let i = 1; i <= 5; i += 1) expect(device.remoteIds.get(`e${i}`)).toBe(i);

    await engine.pushOnce();
    expect(relay.count()).toBe(6);
  });

  test("a backend without have/HEAD settles pessimistically: everything unverified is pushed", async () => {
    const full = await realRelay();
    const { haveEvents: _h, headBlob: _b, ...relay } = full;
    const device = fakeDevice();
    device.commitLocal(plain("e1", 2_001, "device-a", "一条"));
    device.putLocalBlob("bookfile:b1", new Uint8Array(4));
    const engine = engineFor(device, relay);
    await engine.pushOnce();
    await engine.syncBlobsOnce();
    device.adoptOtherAccount();
    const before = full.network.log.length;
    await engine.verifyOnce();
    expect(device.outbox.map((e) => e.id)).toEqual(["e1"]);
    expect([...device.blobOutbox]).toEqual(["bookfile:b1"]);
    expect(full.network.log.slice(before)).toEqual([]);
  });

  test("the cycle verifies before anything else moves", async () => {
    const relay = await realRelay();
    const device = fakeDevice();
    device.commitLocal(plain("e1", 2_001, "device-a", "一条"));
    const engine = engineFor(device, relay);
    await engine.pushOnce();
    device.adoptOtherAccount();
    const phases: SyncCycleProgress["phase"][] = [];
    const seen = createSyncEngine({
      store: device.store,
      relay,
      masterKey: () => key,
      observe: () => {},
      onProgress: (p) => {
        if (phases[phases.length - 1] !== p.phase) phases.push(p.phase);
      },
      checkpointPublish: { minEvents: 1_000_000 },
    });
    const outcome = await seen.syncOnce();
    // (push reports only when a batch actually leaves — nothing did here.)
    expect(phases).toEqual(["verify", "blobs", "pull", "checkpoint"]);
    // Verify learned the relay holds e1; nothing was pushed again.
    expect(outcome.verified).toBe(1);
    expect(outcome.pushed).toBe(0);
    expect(relay.count()).toBe(1);
  });
});

describe("events larger than one relay record", () => {
  /** An assistant reply quoting a whole chapter: 3 bytes a character, then base64. */
  function bigReply(id: string, wallMs: number): PlainEvent {
    return {
      id,
      type: "aiMessage.appended",
      hlc: { wallMs, counter: 0, deviceId: "device-a" },
      payload: {
        messageId: id,
        conversationId: "c1",
        role: "assistant",
        seq: 1,
        content: "这一章讲的是".repeat(5_000),
        attachments: [{ attachmentId: "x", kind: "text", text: "原文".repeat(4_000) }],
      },
    };
  }

  test("sync whole, and never hold back the events after them", async () => {
    const relay = await realRelay();
    const a = fakeDevice();
    const b = fakeDevice();
    a.commitLocal(plain("a1", 1_001, "device-a", "前"));
    const reply = bigReply("big", 1_002);
    a.commitLocal(reply);
    for (let i = 2; i <= 4; i += 1) a.commitLocal(plain(`a${i}`, 1_000 + i + 1, "device-a", "后"));

    expect(await engineFor(a, relay).syncOnce()).toMatchObject({ pushed: 5 });
    expect(a.outbox).toEqual([]);
    expect(relay.count()).toBe(5);

    await engineFor(b, relay).syncOnce();
    expect(b.applied.map((e) => e.id)).toEqual(["a1", "big", "a2", "a3", "a4"]);
    expect(b.applied[1]).toEqual(reply);
  });

  test("one event the relay keeps refusing stays queued while every other one leaves", async () => {
    const relay = await realRelay();
    const picky: SyncRelayApi = {
      ...relay,
      async pushEvents(events) {
        // A relay that refuses particular records (a self-hosted one behind
        // the protocol, say) refuses the whole batch they are in.
        if (events.some((e) => e.id.startsWith("stuck"))) throw new RelayError(400, "malformed sealed event");
        return relay.pushEvents(events);
      },
    };
    const a = fakeDevice();
    // More stuck events than one batch holds, between ordinary ones.
    a.commitLocal(plain("ok1", 1_001, "device-a", "…"));
    for (let i = 1; i <= 3; i += 1) a.commitLocal(plain(`stuck${i}`, 1_001 + i, "device-a", "…"));
    for (let i = 2; i <= 4; i += 1) a.commitLocal(plain(`ok${i}`, 1_010 + i, "device-a", "…"));

    const engine = engineFor(a, picky);
    expect(await engine.pushOnce()).toBe(4);
    expect(a.outbox.map((e) => e.id)).toEqual(["stuck1", "stuck2", "stuck3"]);
    expect([...a.failed.keys()].sort()).toEqual(["stuck1", "stuck2", "stuck3"]);
    // A later edit is not held back behind them either.
    a.commitLocal(plain("ok5", 1_020, "device-a", "…"));
    expect(await engine.pushOnce()).toBe(1);
    expect(a.outbox.map((e) => e.id)).toEqual(["stuck1", "stuck2", "stuck3"]);
  });

  test("a large event the account has no room for waits for room, without holding back the rest", async () => {
    const relay = await realRelay();
    let room = false;
    const full: SyncRelayApi = {
      ...relay,
      async putBlob(key, bytes) {
        if (!room) throw new RelayError(413, "account blob quota exceeded", "relay/blob-quota-exceeded");
        return relay.putBlob(key, bytes);
      },
    };
    const a = fakeDevice();
    a.commitLocal(bigReply("big", 1_001));
    a.commitLocal(plain("after", 1_002, "device-a", "后"));
    const engine = engineFor(a, full);

    // Reported like a file the account has no room for, not as a failed cycle.
    expect(await engine.syncOnce()).toMatchObject({ pushed: 1, uploadErrorCode: "sync/quota" });
    expect(a.outbox.map((e) => e.id)).toEqual(["big"]);
    expect(relay.count()).toBe(1);

    room = true;
    expect(await engine.syncOnce()).toMatchObject({ pushed: 1 });
    expect(a.outbox).toEqual([]);
  });

  test("a large event refused by the reading-data ceiling reports that ceiling, not the file storage", async () => {
    const relay = await realRelay();
    const full: SyncRelayApi = {
      ...relay,
      async putBlob(key, bytes) {
        if (key.startsWith("eventbody:")) {
          throw new RelayError(413, "account blob quota for reading data exceeded", "relay/record-quota-exceeded");
        }
        return relay.putBlob(key, bytes);
      },
    };
    const a = fakeDevice();
    a.commitLocal(bigReply("big", 1_001));
    a.commitLocal(plain("after", 1_002, "device-a", "后"));

    expect(await engineFor(a, full).syncOnce()).toMatchObject({ pushed: 1, uploadErrorCode: "sync/record-quota" });
    expect(a.outbox.map((e) => e.id)).toEqual(["big"]);
  });

  test("an event whose body passes the protocol's cap stays queued without uploading a byte", async () => {
    const relay = await realRelay();
    const uploads: string[] = [];
    const watched: SyncRelayApi = {
      ...relay,
      async putBlob(key, bytes) {
        uploads.push(key);
        return relay.putBlob(key, bytes);
      },
      async putBlobPart(key, index, parts, bytes, upload) {
        uploads.push(key);
        return relay.putBlobPart(key, index, parts, bytes, upload);
      },
    };
    // One byte of content per character: past the cap whatever else the JSON holds.
    const huge: PlainEvent = {
      ...bigReply("huge", 1_001),
      payload: {
        messageId: "huge",
        conversationId: "c1",
        role: "assistant",
        seq: 1,
        content: "x".repeat(SYNC_MAX_EVENT_BODY_BYTES),
      },
    };
    const a = fakeDevice();
    a.commitLocal(huge);
    a.commitLocal(plain("after", 1_002, "device-a", "后"));

    expect(await engineFor(a, watched).syncOnce()).toMatchObject({ pushed: 1, uploadErrorCode: "sync/file-too-large" });
    expect(uploads).toEqual([]);
    expect(a.outbox.map((e) => e.id)).toEqual(["huge"]);
  });

  test("a backfilled page resolves its large events too", async () => {
    const relay = await realRelay();
    const p = fakeDevice();
    p.commitLocal(bigReply("big", 2_001));
    for (let i = 2; i <= 3; i += 1) p.commitLocal(plain(`e${i}`, 2_000 + i, "device-p", "…"));
    const publisher = engineFor(p, relay, undefined, { checkpointPublish: { minEvents: 1, retryMs: 0 } });
    await publisher.pushOnce();
    await publisher.pullOnce();
    expect((await publisher.checkpointOnce()).published).toBe(true);

    const fresh = fakeDevice();
    expect(await engineFor(fresh, relay).syncOnce()).toMatchObject({ bootstrapped: true, backfillRemaining: 0 });
    expect(fresh.knownIds.has("big")).toBe(true);
  });
});

describe("a cycle after a long gap", () => {
  /** B's backlog on the relay, then A's own edits waiting to leave. */
  async function longGap(pages: number) {
    const relay = await realRelay();
    const b = fakeDevice();
    for (let i = 1; i <= pages * 2; i += 1) b.commitLocal(plain(`b${i}`, 1_000 + i, "device-b", `B 的第${i}条`));
    await engineFor(b, relay).pushOnce();
    const a = fakeDevice();
    a.commitLocal(plain("a1", 900, "device-a", "离线时写的笔记"));
    a.putLocalBlob("bookfile:a", new Uint8Array(8));
    return { relay, a };
  }

  test("this device's edits leave even when the backlog cannot be pulled to the end", async () => {
    const { relay, a } = await longGap(5);
    let pulls = 0;
    const dropping: SyncRelayApi = {
      ...relay,
      async pullEvents(after, limit) {
        pulls += 1;
        // The connection drops (or the phone is backgrounded) mid-backlog.
        if (pulls === 3) throw new TypeError("network connection was lost");
        return relay.pullEvents(after, limit);
      },
    };
    await expect(engineFor(a, dropping).syncOnce()).rejects.toThrow("network connection was lost");
    // The edit and the file are on the relay: a pull failure never holds back the upload.
    expect(a.outbox).toEqual([]);
    expect(relay.shelf.has("bookfile:a")).toBe(true);
    // The pages that landed before the drop are kept; the next cycle resumes there.
    expect(a.cursorValue()).toBe(4);
    await engineFor(a, relay).syncOnce();
    expect(a.applied.filter((e) => e.id.startsWith("b"))).toHaveLength(10);
  });

  test("a refused push does not keep the backlog from arriving", async () => {
    const { relay, a } = await longGap(2);
    const full: SyncRelayApi = {
      ...relay,
      async pushEvents() {
        throw new RelayError(413, "account event quota exceeded", "relay/event-quota-exceeded");
      },
    };
    await expect(engineFor(a, full).syncOnce()).rejects.toMatchObject({ status: 413 });
    expect(a.applied.filter((e) => e.id.startsWith("b"))).toHaveLength(4);
    expect(a.outbox.map((e) => e.id)).toEqual(["a1"]);
  });

  test("a signed-out upload stops the cycle before it pulls", async () => {
    const { relay, a } = await longGap(1);
    const signedOut: SyncRelayApi = {
      ...relay,
      async putBlob() {
        throw new RelayError(401, "authentication required");
      },
    };
    await expect(engineFor(a, signedOut).syncOnce()).rejects.toMatchObject({ status: 401 });
    expect(relay.network.exchanges({ method: "GET", path: "/v1/events?" })).toHaveLength(0);
  });
});

describe("checkpoints: bootstrap from a snapshot, then backfill", () => {
  async function publisher(relay: RealRelay, n = 7) {
    const device = fakeDevice();
    for (let i = 1; i <= n; i += 1) device.commitLocal(plain(`e${i}`, 2_000 + i, "device-p", `第${i}条`));
    const engine = engineFor(device, relay, undefined, {
      checkpointPublish: { minEvents: 1, retryMs: 0 },
    });
    // push, then a pull settles the cursor at the mailbox end → mailbox-exact.
    await engine.pushOnce();
    await engine.pullOnce();
    const cut = await engine.checkpointOnce();
    return { device, engine, cut };
  }

  test("publishing requires a mailbox-exact log and lands the blob + metadata", async () => {
    const relay = await realRelay();
    const { device, cut } = await publisher(relay);
    expect(cut.published).toBe(true);
    const meta = await relay.latestSnapshot(1);
    expect(meta).toMatchObject({ frontierSeq: 7, schemaVersion: 1 });
    expect(relay.shelf.has(meta!.blobKey)).toBe(true);
    expect(device.checkpoints.find((c) => c.origin === "publish")?.published).toBe(true);

    // Nothing new since: not due again.
    const again = await engineFor(device, relay, undefined, {
      checkpointPublish: { minEvents: 1, everyEvents: 5, retryMs: 0 },
    }).checkpointOnce();
    expect(again.published).toBe(false);
    // With unpushed local events the store refuses to cut — no lie is published.
    device.commitLocal(plain("e8", 2_008, "device-p", "第8条"));
    for (let i = 9; i <= 13; i += 1) device.commitLocal(plain(`e${i}`, 2_000 + i, "device-p", `第${i}条`));
    const refused = await engineFor(device, relay, undefined, {
      checkpointPublish: { minEvents: 1, everyEvents: 1, retryMs: 0 },
    }).checkpointOnce();
    expect(refused.published).toBe(false);
    expect((await relay.latestSnapshot(1))?.frontierSeq).toBe(7);
  });

  test("a fresh device restores the snapshot, syncs the tail, and backfills the log", async () => {
    const relay = await realRelay();
    const { device: p, engine: pEngine } = await publisher(relay);
    // The tail: one more event after the snapshot was cut.
    p.commitLocal(plain("e8", 2_008, "device-p", "第8条"));
    await pEngine.pushOnce();

    const fresh = fakeDevice();
    const engine = engineFor(fresh, relay);
    const pulls = () => relay.network.exchanges({ method: "GET", path: "/v1/events?" }).length;
    const pullsBefore = pulls();
    const outcome = await engine.syncOnce();
    expect(outcome.bootstrapped).toBe(true);
    // The shelf was complete after the restore; the tail came through the
    // ordinary pull; the clock observed the frontier.
    expect(fresh.applied.map((e) => e.id)).toEqual(["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8"]);
    expect(fresh.observed.some((s) => s.wallMs === 2_007)).toBe(true);
    expect(fresh.cursorValue()).toBe(8);
    // Backfill: 5 pages × batch 2 covers the 7 pre-frontier events in one cycle.
    expect(outcome.backfillRemaining).toBe(0);
    expect(outcome.backfilled).toBe(7);
    expect(fresh.backfillState()?.complete).toBe(true);
    for (let i = 1; i <= 8; i += 1) expect(fresh.remoteIds.get(`e${i}`)).toBe(i);
    // The tail pull from the frontier + backfill pages: never the whole
    // mailbox through the merge path.
    expect(pulls() - pullsBefore).toBeLessThanOrEqual(6);
  });

  test("backfill is sliced per cycle and resumes from its cursor", async () => {
    const relay = await realRelay();
    await publisher(relay, 9);
    const fresh = fakeDevice();
    const engine = engineFor(fresh, relay);
    expect(await engine.bootstrapOnce()).toBe("restored");
    const first = await engine.backfillOnce(2); // 2 pages × 2 = 4 events
    expect(first).toEqual({ appended: 4, remaining: 5 });
    const second = await engine.backfillOnce(2);
    expect(second).toEqual({ appended: 4, remaining: 1 });
    const third = await engine.backfillOnce(2);
    expect(third).toEqual({ appended: 1, remaining: 0 });
    expect(fresh.knownIds.size).toBe(9);
    expect(await engine.backfillOnce()).toEqual({ appended: 0, remaining: 0 });
  });

  test("backfill reports the frontier it runs to and its position after every page", async () => {
    const relay = await realRelay();
    await publisher(relay, 5);
    const fresh = fakeDevice();
    const seen: Array<{ phase: string; backfilled: number; frontier: number; cursor: number }> = [];
    const engine = engineFor(fresh, relay, undefined, {
      onProgress: (progress) =>
        void seen.push({
          phase: progress.phase,
          backfilled: progress.backfilled,
          frontier: progress.backfillFrontier,
          cursor: progress.backfillCursor,
        }),
    });
    await engine.bootstrapOnce();
    seen.length = 0;
    await engine.backfillOnce(2);
    expect(seen).toEqual([
      { phase: "backfill", backfilled: 0, frontier: 5, cursor: 0 },
      { phase: "backfill", backfilled: 2, frontier: 5, cursor: 2 },
      { phase: "backfill", backfilled: 4, frontier: 5, cursor: 4 },
    ]);
    // The next cycle counts its own events and picks up at the stored cursor.
    seen.length = 0;
    await engine.backfillOnce(2);
    expect(seen).toEqual([
      { phase: "backfill", backfilled: 0, frontier: 5, cursor: 4 },
      { phase: "backfill", backfilled: 1, frontier: 5, cursor: 5 },
    ]);
  });

  test("a checkpoint is due at exactly the first size and the interval, not one event before", async () => {
    const relay = await realRelay();
    const device = fakeDevice();
    const engine = engineFor(device, relay, undefined, {
      checkpointPublish: { minEvents: 3, everyEvents: 2, retryMs: 0 },
    });
    const published: number[] = [];
    for (let i = 1; i <= 6; i += 1) {
      device.commitLocal(plain(`e${i}`, 2_000 + i, "device-p", `第${i}条`));
      await engine.pushOnce();
      await engine.pullOnce();
      if ((await engine.checkpointOnce()).published) published.push(i);
    }
    expect(published).toEqual([3, 5]);
  });

  test("unconfirmed local writes ride on top of the snapshot; confirmed history skips it", async () => {
    const relay = await realRelay();
    await publisher(relay);
    // A fresh device that already changed a preference before connecting.
    const fresh = fakeDevice();
    fresh.commitLocal(plain("local-1", 9_000, "device-x", "本机新事件"));
    const outcome = await engineFor(fresh, relay).syncOnce();
    expect(outcome.bootstrapped).toBe(true);
    expect(fresh.applied.map((e) => e.id)).toEqual(["e1", "e2", "e3", "e4", "e5", "e6", "e7", "local-1"]);
    expect(relay.count()).toBe(8);
    expect(outcome.backfillRemaining).toBe(0);

    // A device whose log was confirmed by SOME mailbox replays instead.
    const veteran = fakeDevice();
    veteran.commitLocal(plain("old-1", 1_500, "device-y", "本机旧事件"));
    veteran.remoteIds.set("old-1", 3);
    veteran.outbox.length = 0;
    const engine = engineFor(veteran, relay);
    expect(await engine.bootstrapOnce()).toBe("skipped");
    const replayed = await engine.syncOnce();
    expect(replayed.bootstrapped).toBe(false);
    expect(replayed.pulled).toBe(8);
    expect(veteran.backfillState()).toBeNull();
  });

  test("a checkpoint upload the relay refuses for room does not fail the cycle", async () => {
    const relay = await realRelay();
    const full: SyncRelayApi = {
      ...relay,
      async putBlob(key, bytes) {
        if (key.startsWith("snapshot:")) throw new RelayError(413, "account blob quota exceeded");
        return relay.putBlob(key, bytes);
      },
    };
    const device = fakeDevice();
    for (let i = 1; i <= 7; i += 1) device.commitLocal(plain(`e${i}`, 2_000 + i, "device-p", `第${i}条`));
    const engine = engineFor(device, full, undefined, {
      checkpointPublish: { minEvents: 1, retryMs: 0 },
    });
    await engine.pushOnce();
    await engine.pullOnce();
    // Refused, logged, and over — not thrown: the cycle that carries a
    // shelf's covers and events must not die on an optional upload.
    const cut = await engine.checkpointOnce();
    expect(cut.published).toBe(false);
    expect(await relay.latestSnapshot(1)).toBeNull();
    expect(device.checkpoints.find((c) => c.origin === "publish")?.published).toBe(false);
    // A whole cycle over the same relay completes too.
    const outcome = await engine.syncOnce();
    expect(outcome.pushed).toBe(0);
    expect(outcome.uploadErrorCode).toBe("sync/quota");
    // A transient failure is still the cycle's to report.
    const flaky: SyncRelayApi = {
      ...relay,
      async putBlob(key, bytes) {
        if (key.startsWith("snapshot:")) throw new RelayError(503, "relay hiccup");
        return relay.putBlob(key, bytes);
      },
    };
    await expect(
      engineFor(device, flaky, undefined, { checkpointPublish: { minEvents: 1, retryMs: 0 } }).checkpointOnce(),
    ).rejects.toThrow("relay 503");
  });

  test("a publish that loses the race to a fresher snapshot deletes its redundant upload", async () => {
    const relay = await realRelay();
    const { device } = await publisher(relay);
    device.commitLocal(plain("e8", 2_008, "device-p", "第8条"));
    const e = engineFor(device, relay, undefined, {
      checkpointPublish: { minEvents: 1, everyEvents: 1, retryMs: 0 },
    });
    await e.pushOnce();
    await e.pullOnce();
    // The race: our "is it due?" read sees the old snapshot, but by the time
    // the PUT lands another device has published further ahead.
    const other = fakeDevice();
    other.commitLocal(plain("e9", 2_009, "device-o", "第9条"));
    const otherEngine = engineFor(other, await anotherDevice(relay), undefined, {
      checkpointPublish: { minEvents: 1, everyEvents: 1, retryMs: 0 },
    });
    await otherEngine.pushOnce();
    await otherEngine.pullOnce();
    expect((await otherEngine.checkpointOnce()).published).toBe(true);
    const theirs = await relay.latestSnapshot(1);
    expect(theirs?.frontierSeq).toBe(9);
    const racy = { ...relay, latestSnapshot: async () => ({ ...theirs!, frontierSeq: 0 }) };
    const attempt = await engineFor(device, racy, undefined, {
      checkpointPublish: { minEvents: 1, everyEvents: 1, retryMs: 0 },
    }).checkpointOnce();
    expect(attempt.published).toBe(false);
    const ours = device.checkpoints.filter((c) => c.origin === "publish").pop()!;
    expect(ours.published).toBe(false);
    expect(ours.blobKey).not.toBe(theirs?.blobKey);
    expect(relay.shelf.has(ours.blobKey)).toBe(false);
    expect(await relay.latestSnapshot(1)).toEqual(theirs);
  });
});

describe("a relay that predates the verification/snapshot endpoints", () => {
  test("404/405 answers degrade to the pessimistic path instead of failing the cycle", async () => {
    const older = await realRelay();
    // What a relay without the routes answers them with.
    older.network.inject({ method: "POST", path: "/v1/events/have" }, { kind: "status", status: 404 });
    older.network.inject({ method: "HEAD", path: "/v1/blobs/" }, { kind: "status", status: 405 });
    older.network.inject({ method: "GET", path: "/v1/snapshots" }, { kind: "status", status: 404 });
    older.network.inject({ method: "PUT", path: "/v1/snapshots" }, { kind: "status", status: 404 });
    const device = fakeDevice();
    device.commitLocal(plain("e1", 2_001, "device-a", "一条"));
    device.putLocalBlob("bookfile:b1", new Uint8Array(4));
    const engine = engineFor(device, older, undefined, { checkpointPublish: { minEvents: 1, retryMs: 0 } });
    await engine.pushOnce();
    await engine.syncBlobsOnce();
    device.adoptOtherAccount();
    const outcome = await engine.syncOnce();
    // Everything unverified was assumed missing and pushed again (the relay
    // dedups by id), the blob re-uploaded, no bootstrap, no publish, no error.
    expect(outcome.verified).toBe(2);
    expect(outcome.bootstrapped).toBe(false);
    expect(device.unverified.size + device.unverifiedBlobs.size).toBe(0);
    expect(older.count()).toBe(1);
    expect(older.network.exchanges({ method: "PUT", path: "/v1/snapshots" })).toEqual([]);
  });
});

describe("checkpoint publish pacing", () => {
  test("a cycle that pushed does not publish; the next pull-only cycle does", async () => {
    const relay = await realRelay();
    const device = fakeDevice();
    for (let i = 1; i <= 3; i += 1) device.commitLocal(plain(`e${i}`, 2_000 + i, "device-a", `第${i}条`));
    const engine = engineFor(device, relay, undefined, { checkpointPublish: { minEvents: 1, retryMs: 60_000 } });
    const first = await engine.syncOnce();
    expect(first.pushed).toBe(3);
    expect(await relay.latestSnapshot(1)).toBeNull();
    // Nothing to push now: the pull settles the cursor and the publish lands,
    // even though the retry window has not elapsed (no attempt was made).
    const second = await engine.syncOnce();
    expect(second.pushed).toBe(0);
    expect((await relay.latestSnapshot(1))?.frontierSeq).toBe(3);
  });
});
