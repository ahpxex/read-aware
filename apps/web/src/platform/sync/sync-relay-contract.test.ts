/**
 * The relay port's contract (`SyncRelayApi`), held by every implementation
 * the engine meets: the first-party relay through the app's relay client
 * (run in process — tests/helpers/sync-relay.ts), the transport feed over the
 * WebDAV plugin (tests/helpers/webdav-server.ts), and the in-memory fake relay
 * kept in sync-test-kit.ts. One list of scenarios runs against all three, so
 * the fake cannot drift from the relay it stands in for, and a plugin backend
 * keeps what the engine assumes of any backend.
 *
 * Where the backends differ by design the scenario says so by capability: a
 * numbered mailbox (relay, fake) answers a re-pushed id with its first seq
 * and never serves it twice; a dumb-storage feed may serve a re-pushed event
 * twice (merge is idempotent by id), and keeps no blob versions.
 */
import { describe, expect, test } from "bun:test";
import { realRelay } from "@tests/helpers/sync-relay";
import { webdavFolder } from "@tests/helpers/webdav-server";
import { blobUploadId, sealEvent } from "../sync-envelope";
import type { SyncRelayApi } from "./sync-engine";
import { fakeRelay, plain, testMasterKey } from "./sync-test-kit";

type Backend = {
  name: string;
  /** Numbered mailbox: idempotent by id, exactly-once pulls, seqs. */
  numbered: boolean;
  /** Two devices of one account (or folder). */
  open(): Promise<{ a: SyncRelayApi; b: SyncRelayApi }>;
};

const BACKENDS: Backend[] = [
  {
    name: "relay (in process, through the relay client)",
    numbered: true,
    async open() {
      const a = await realRelay();
      return { a, b: await realRelay({ server: a.server, email: a.email }) };
    },
  },
  {
    name: "fake relay (sync-test-kit)",
    numbered: true,
    async open() {
      const relay = fakeRelay();
      return { a: relay, b: relay };
    },
  },
  {
    name: "WebDAV (transport feed over the plugin)",
    numbered: false,
    async open() {
      const folder = webdavFolder();
      return { a: folder.device("device-a"), b: folder.device("device-b") };
    },
  },
];

/** The relay's batch cap (`maxBatch` in apps/relay/src/ports.ts DEFAULT_CONFIG). */
const RELAY_MAX_BATCH = 500;

const sealed = (id: string, wallMs: number) => sealEvent(testMasterKey, plain(id, wallMs, "device-a", `event ${id}`));

/**
 * Pull everything after `from` in pages of `limit`, checking the paging rules
 * the engine relies on: a short page is the end of the feed (so a page is
 * never short while more is held), and an empty one keeps the cursor. A
 * numbered mailbox also never serves more than `limit`; a feed serves whole
 * batches, so its page may run past `limit` by the rest of one.
 */
async function drain(relay: SyncRelayApi, limit: number, from = 0, numbered = true) {
  const ids: string[] = [];
  let after = from;
  for (let pages = 0; pages < 100; pages += 1) {
    const page = await relay.pullEvents(after, limit);
    if (numbered) expect(page.events.length).toBeLessThanOrEqual(limit);
    if (page.events.length > 0) expect(page.next).not.toBe(after);
    else expect(page.next).toBe(after);
    if (page.seqs) {
      expect(page.seqs).toHaveLength(page.events.length);
      expect(page.next).toBe(page.seqs.at(-1) ?? after);
    }
    ids.push(...page.events.map((event) => event.id));
    after = page.next;
    if (page.events.length < limit) return { ids, next: after };
  }
  throw new Error("the feed never ended");
}

const bytes = (length: number, seed: number) => new Uint8Array(length).map((_, i) => (i * 31 + seed) % 256);

for (const backend of BACKENDS) {
  describe(backend.name, () => {
    test("pushed events come back through pull, in pages no longer than asked", async () => {
      const { a, b } = await backend.open();
      await a.pushEvents([sealed("e1", 1_001), sealed("e2", 1_002)]);
      await a.pushEvents([sealed("e3", 1_003), sealed("e4", 1_004), sealed("e5", 1_005)]);
      const { ids, next } = await drain(b, 2, 0, backend.numbered);
      expect(ids.sort()).toEqual(["e1", "e2", "e3", "e4", "e5"]);
      // Past the end: nothing, and the cursor stays where it is.
      expect(await b.pullEvents(next, 2)).toMatchObject({ events: [], next });
    });

    test("a push sent again after a lost acknowledgement loses nothing", async () => {
      const { a, b } = await backend.open();
      const first = await a.pushEvents([sealed("e1", 1_001), sealed("e2", 1_002)]);
      const again = await a.pushEvents([sealed("e2", 1_002), sealed("e3", 1_003)]);
      const { ids } = await drain(b, 10, 0, backend.numbered);
      expect([...new Set(ids)].sort()).toEqual(["e1", "e2", "e3"]);
      if (backend.numbered) {
        expect(again.e2).toBe(first.e2);
        expect(ids).toHaveLength(3);
      }
    });

    test("a pull resumed from any cursor it handed out serves exactly the rest", async () => {
      const { a, b } = await backend.open();
      for (let i = 1; i <= 5; i += 1) await a.pushEvents([sealed(`e${i}`, 1_000 + i)]);
      const head = await b.pullEvents(0, 2);
      const rest = await drain(b, 2, head.next, backend.numbered);
      expect([...head.events.map((event) => event.id), ...rest.ids].sort()).toEqual(["e1", "e2", "e3", "e4", "e5"]);
    });

    test("a whole blob round trips, and an absent one reads as null", async () => {
      const { a, b } = await backend.open();
      const sealedBlob = bytes(90, 1);
      await a.putBlob("bookfile:b1", sealedBlob);
      expect(await b.getBlob("bookfile:b1")).toEqual(sealedBlob);
      expect(await b.getBlob("bookfile:absent")).toBeNull();
    });

    test("a chunked blob commits only once every part landed, and reads back part by part", async () => {
      const { a, b } = await backend.open();
      const upload = blobUploadId(testMasterKey, "bookfile:big", 3, 16, "digest-1");
      const parts = [bytes(57, 1), bytes(57, 2), bytes(50, 3)];
      await a.putBlobPart("bookfile:big", 0, 3, parts[0], upload);
      await a.putBlobPart("bookfile:big", 2, 3, parts[2], upload);
      await expect(a.commitBlob("bookfile:big", 3, upload)).rejects.toThrow();
      expect(await b.getBlob("bookfile:big")).toBeNull();
      await a.putBlobPart("bookfile:big", 1, 3, parts[1], upload);
      await a.commitBlob("bookfile:big", 3, upload);
      expect(await b.getBlob("bookfile:big")).toEqual(new Uint8Array([2, 0, 0, 0, 3]));
      for (const [index, part] of parts.entries()) expect(await b.getBlobPart("bookfile:big", index)).toEqual(part);
      await expect(b.getBlobPart("bookfile:big", 3)).rejects.toThrow();
    });

    if (!backend.numbered) return;

    test("held ids answer with their seqs; unknown ids are left out", async () => {
      const { a, b } = await backend.open();
      const seqs = await a.pushEvents([sealed("e1", 1_001), sealed("e2", 1_002)]);
      expect(await b.haveEvents?.(["e1", "e2", "e9"])).toEqual({ e1: seqs.e1, e2: seqs.e2 });
    });

    test("HEAD reports what is stored: sealed bytes, part count, staged parts", async () => {
      const { a, b } = await backend.open();
      await a.putBlob("cover:b1", bytes(70, 4));
      expect(await b.headBlob?.("cover:b1")).toEqual({ bytes: 70, parts: 0 });
      expect(await b.headBlob?.("cover:none")).toBeNull();
      const upload = blobUploadId(testMasterKey, "bookfile:big", 2, 16, "digest-1");
      await a.putBlobPart("bookfile:big", 0, 2, bytes(57, 1), upload);
      expect(await b.stagedBlobParts?.("bookfile:big", 2, upload)).toBe(1);
      // Uncommitted parts are not the blob.
      expect(await b.headBlob?.("bookfile:big")).toBeNull();
      await a.putBlobPart("bookfile:big", 1, 2, bytes(40, 2), upload);
      await a.commitBlob("bookfile:big", 2, upload);
      expect(await b.headBlob?.("bookfile:big")).toEqual({ bytes: 97, parts: 2 });
    });

    test("a committed upload names its version; a newer one retires the old version's parts", async () => {
      const { a, b } = await backend.open();
      const first = blobUploadId(testMasterKey, "bookfile:big", 2, 16, "digest-1");
      const second = blobUploadId(testMasterKey, "bookfile:big", 2, 16, "digest-2");
      for (const index of [0, 1]) await a.putBlobPart("bookfile:big", index, 2, bytes(57, index), first);
      await a.commitBlob("bookfile:big", 2, first);
      const pinned = await b.getBlobVersioned?.("bookfile:big");
      expect(pinned?.version).toBe(first);
      for (const index of [0, 1]) await a.putBlobPart("bookfile:big", index, 2, bytes(57, 10 + index), second);
      // Staged, not committed: the pinned version still reads.
      expect(await b.getBlobPart("bookfile:big", 1, first)).toEqual(bytes(57, 1));
      await a.commitBlob("bookfile:big", 2, second);
      expect((await b.getBlobVersioned?.("bookfile:big"))?.version).toBe(second);
      await expect(b.getBlobPart("bookfile:big", 1, first)).rejects.toMatchObject({ status: 404 });
      expect(await b.getBlobPart("bookfile:big", 1, second)).toEqual(bytes(57, 11));
    });

    test("one record over the limit, or a batch over the limit, refuses the whole push", async () => {
      const { a } = await backend.open();
      const huge = { ...sealed("big", 1_001), ciphertext: "A".repeat(300_000) };
      await expect(a.pushEvents([sealed("ok", 1_000), huge])).rejects.toMatchObject({
        status: 413,
        relayCode: "relay/event-too-large",
      });
      const many = Array.from({ length: RELAY_MAX_BATCH + 1 }, (_, i) => sealed(`m${i}`, 2_000 + i));
      await expect(a.pushEvents(many)).rejects.toMatchObject({ status: 413, relayCode: "relay/batch-too-large" });
      expect(await a.haveEvents?.(["ok", "m0"])).toEqual({});
    });

    test("a blob key outside the protocol's shape, or an empty body, is refused", async () => {
      const { a } = await backend.open();
      await expect(a.putBlob("bookfile:has space", bytes(10, 1))).rejects.toMatchObject({ status: 400 });
      await expect(a.putBlob("bookfile:empty", new Uint8Array(0))).rejects.toMatchObject({ status: 400 });
    });

    test("a snapshot publishes only over an uploaded blob and a frontier the mailbox reached", async () => {
      const { a, b } = await backend.open();
      await a.pushEvents([sealed("e1", 1_001), sealed("e2", 1_002)]);
      const meta = (blobKey: string, frontierSeq: number) => ({
        blobKey,
        frontierSeq,
        schemaVersion: 1,
        byteSize: 70,
        deviceId: "device-a",
      });
      // No blob behind it.
      expect(await a.publishSnapshot?.(meta("snapshot:v1:device-a:1", 2))).toBe("conflict");
      await a.putBlob("snapshot:v1:device-a:1", bytes(70, 1));
      // Past what the mailbox holds.
      expect(await a.publishSnapshot?.(meta("snapshot:v1:device-a:1", 3))).toBe("conflict");
      expect(await a.publishSnapshot?.(meta("snapshot:v1:device-a:1", 2))).toBe("published");
      expect(await b.latestSnapshot?.(1)).toMatchObject({ blobKey: "snapshot:v1:device-a:1", frontierSeq: 2 });
      // An older or equal frontier under another key loses.
      await a.putBlob("snapshot:v1:device-b:1", bytes(70, 2));
      expect(await b.publishSnapshot?.(meta("snapshot:v1:device-b:1", 2))).toBe("conflict");
      // A newer one replaces it, and the replaced blob leaves the shelf.
      await a.pushEvents([sealed("e3", 1_003)]);
      expect(await b.publishSnapshot?.(meta("snapshot:v1:device-b:1", 3))).toBe("published");
      expect(await a.latestSnapshot?.(1)).toMatchObject({ blobKey: "snapshot:v1:device-b:1", frontierSeq: 3 });
      expect(await a.getBlob("snapshot:v1:device-a:1")).toBeNull();
    });

    test("a delete names the mailbox it saw; the deletion feed announces what was held", async () => {
      const { a, b } = await backend.open();
      await a.pushEvents([sealed("e1", 1_001)]);
      await a.putBlob("bookfile:b1", bytes(40, 1));
      await b.pushEvents([sealed("e2", 1_002)]);
      // A deletion decided before e2 arrived is stale.
      await expect(a.deleteBlob?.("bookfile:b1", { frontierSeq: 1 })).rejects.toMatchObject({ status: 409 });
      expect(await b.getBlob("bookfile:b1")).not.toBeNull();
      await a.deleteBlob?.("bookfile:b1", { frontierSeq: 2 });
      expect(await b.getBlob("bookfile:b1")).toBeNull();
      const feed = await b.blobDeletionsAfter?.(0, 10);
      expect(feed?.keys).toEqual(["bookfile:b1"]);
      // Deleting what the relay does not hold announces nothing.
      await a.deleteBlob?.("bookfile:never", { frontierSeq: 2 });
      expect(await b.blobDeletionsAfter?.(feed?.next ?? 0, 10)).toMatchObject({ keys: [], next: feed?.next });
    });

    test("the quota reports what the account's blobs use against its cap", async () => {
      const { a } = await backend.open();
      const before = await a.blobQuota?.();
      await a.putBlob("bookfile:b1", bytes(90, 1));
      const after = await a.blobQuota?.();
      expect(after?.usedBytes).toBe((before?.usedBytes ?? 0) + 90);
      expect(after?.maxBytes === null || (after?.maxBytes ?? 0) > 0).toBe(true);
    });
  });
}
